import { expect, test, type Page } from '@playwright/test'
// Sample books shared with the web app's browser tests.
import { cbz, epub, pdf } from '../../web/e2e/fixtures.mjs'
import type { FromReader, ToReader } from '../src/reader/protocol'
import { READER_HTML } from '../src/reader/reader-html.generated'

const LOOK = { bg: '#12111A', text: '#ECEAF4', accent: '#9C95F0', fontSize: 100, flow: 'paginated' as const, rtl: false }

/** Loads the reader page the way the app does: as HTML with a base URL, talking through postMessage. */
async function openReader(page: Page) {
  await page.route('https://reader.invalid/', (route) => route.fulfill({ contentType: 'text/html', body: READER_HTML }))
  await page.addInitScript(() => {
    const w = window as unknown as { messages: unknown[]; ReactNativeWebView: { postMessage(d: string): void } }
    w.messages = []
    w.ReactNativeWebView = { postMessage: (d: string) => w.messages.push(JSON.parse(d)) }
  })
  await page.goto('https://reader.invalid/')
  await waitFor(page, (m) => m.type === 'ready')
}

const send = (page: Page, msg: ToReader) => page.evaluate((m) => (window as unknown as { reader: { receive(x: unknown): void } }).reader.receive(m), msg)

async function giveBook(page: Page, bytes: Uint8Array, open: Omit<Extract<ToReader, { type: 'open' }>, 'type' | 'look' | 'highlights'> & { highlights?: string[] }) {
  const b64 = Buffer.from(bytes).toString('base64')
  // Small pieces, so the test also covers putting a book back together.
  for (let i = 0; i < b64.length; i += 4096) await send(page, { type: 'chunk', data: b64.slice(i, i + 4096) })
  await send(page, { type: 'open', look: LOOK, highlights: [], ...open })
}

async function messages(page: Page): Promise<FromReader[]> {
  return page.evaluate(() => (window as unknown as { messages: FromReader[] }).messages)
}

async function waitFor(page: Page, pick: (m: FromReader) => boolean, after = 0): Promise<FromReader> {
  let found: FromReader | undefined
  await expect
    .poll(async () => {
      found = (await messages(page)).slice(after).find(pick)
      const err = (await messages(page)).find((m) => m.type === 'error')
      if (err) throw new Error(`reader error: ${JSON.stringify(err)}`)
      return !!found
    })
    .toBe(true)
  return found!
}

test('opens an EPUB, lists its contents and turns pages', async ({ page }) => {
  await openReader(page)
  await giveBook(page, epub(), { format: 'epub', name: 'lantern.epub', locator: null, fraction: 0 })
  const opened = await waitFor(page, (m) => m.type === 'opened')
  expect(opened.type === 'opened' && opened.toc.map((t) => t.label)).toEqual(['Chapter One', 'Chapter Two'])
  const first = await waitFor(page, (m) => m.type === 'relocate')
  const start = first.type === 'relocate' ? first.fraction : 0
  await send(page, { type: 'turn', dir: 'next' })
  await waitFor(page, (m) => m.type === 'relocate' && m.fraction > start)
  // Let the page-turn animation finish before jumping.
  await page.waitForTimeout(600)

  // Jumping to the second chapter, then reopening at the saved place, lands in the same chapter.
  const before = (await messages(page)).length
  await send(page, { type: 'goto', target: opened.type === 'opened' ? opened.toc[1].href : '' })
  const there = await waitFor(page, (m) => m.type === 'relocate' && m.label === 'Chapter Two', before)
  await page.reload()
  await waitFor(page, (m) => m.type === 'ready')
  await giveBook(page, epub(), { format: 'epub', name: 'lantern.epub', locator: there.type === 'relocate' ? there.locator : null, fraction: 0 })
  await waitFor(page, (m) => m.type === 'relocate' && m.label === 'Chapter Two')
})

test('opens a PDF at a saved page', async ({ page }) => {
  await openReader(page)
  await giveBook(page, pdf(), { format: 'pdf', name: 'harbor.pdf', locator: 'page:2', fraction: 0 })
  await waitFor(page, (m) => m.type === 'opened' && m.pages === 2)
  await waitFor(page, (m) => m.type === 'relocate' && m.locator === 'page:2' && m.fraction === 1)
  await expect(page.locator('canvas.page')).toBeVisible()
  const n = (await messages(page)).length
  await send(page, { type: 'turn', dir: 'prev' })
  await waitFor(page, (m) => m.type === 'relocate' && m.page === 1, n)
})

test('pages through a comic in natural order, and right to left', async ({ page }) => {
  await openReader(page)
  await giveBook(page, cbz(), { format: 'comic', name: 'tides.cbz', locator: null, fraction: 0 })
  await waitFor(page, (m) => m.type === 'opened' && m.pages === 5)
  await expect(page.locator('img.page')).toBeVisible()
  let n = (await messages(page)).length
  // A tap on the right third goes forward.
  const box = page.viewportSize()!
  await page.mouse.click(box.width - 20, box.height / 2)
  await waitFor(page, (m) => m.type === 'relocate' && m.locator === 'page:2', n)
  await send(page, { type: 'look', look: { ...LOOK, rtl: true } })
  n = (await messages(page)).length
  await page.mouse.click(20, box.height / 2)
  await waitFor(page, (m) => m.type === 'relocate' && m.locator === 'page:3', n)
  // The middle shows the app's controls.
  n = (await messages(page)).length
  await page.mouse.click(box.width / 2, box.height / 2)
  await waitFor(page, (m) => m.type === 'tap', n)
})

test('reports a broken file instead of hanging', async ({ page }) => {
  await openReader(page)
  await giveBook(page, new Uint8Array([1, 2, 3, 4]), { format: 'comic', name: 'broken.cbz', locator: null, fraction: 0 })
  await expect.poll(async () => (await messages(page)).some((m) => m.type === 'error')).toBe(true)
})

test('reads a book aloud sentence by sentence, into the next chapter', async ({ page }) => {
  await openReader(page)
  await giveBook(page, epub(), { format: 'epub', name: 'lantern.epub', locator: null, fraction: 0 })
  await waitFor(page, (m) => m.type === 'relocate')
  await send(page, { type: 'aloud', do: 'toggle' })
  const said: string[] = []
  let last = 0
  const isSay = (m: FromReader): m is Extract<FromReader, { type: 'say' }> => m.type === 'say'
  const next = async () => {
    const m = (await waitFor(page, (x) => isSay(x) && x.id > last)) as Extract<FromReader, { type: 'say' }>
    last = m.id
    said.push(m.text)
    return m
  }
  const first = await next()
  // Pausing hushes the phone; going on says the same sentence again.
  await send(page, { type: 'aloud', do: 'toggle' })
  await waitFor(page, (m) => m.type === 'hush')
  await waitFor(page, (m) => m.type === 'aloud' && m.state === 'paused')
  await send(page, { type: 'aloud', do: 'toggle' })
  expect((await next()).text).toBe(first.text)
  // An answer for the hushed sentence changes nothing.
  await send(page, { type: 'said', id: first.id })
  for (let i = 0; i < 400; i++) {
    if ((await messages(page)).some((m) => m.type === 'relocate' && m.label === 'Chapter Two')) break
    await send(page, { type: 'said', id: last })
    await next()
  }
  expect((await messages(page)).some((m) => m.type === 'relocate' && m.label === 'Chapter Two')).toBe(true)
  expect(new Set(said).size).toBeGreaterThan(2)
  await send(page, { type: 'aloud', do: 'stop' })
  await waitFor(page, (m) => m.type === 'aloud' && m.state === 'stopped')
})
