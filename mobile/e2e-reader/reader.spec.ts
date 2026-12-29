import { expect, test, type Page } from '@playwright/test'
// Sample books shared with the web app's browser tests.
import { cbz, chineseEpub, panelComic, epub, pdf } from '../../web/e2e/fixtures.mjs'
import type { FromReader, ToReader } from '../src/reader/protocol'
import { CHINESE_JS } from '../src/reader/chinese.generated'
import { READER_HTML } from '../src/reader/reader-html.generated'

const LOOK = { bg: '#12111A', text: '#ECEAF4', accent: '#9C95F0', fontSize: 100, flow: 'paginated' as const, rtl: false, panels: false }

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
  // The recap goes by the open section and how far into it the reader is.
  const section = first.type === 'relocate' ? first.section : undefined
  expect(typeof section?.href).toBe('string')
  expect(section!.within).toBeGreaterThanOrEqual(0)
  expect(section!.within).toBeLessThanOrEqual(1)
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

test('marks up a PDF: shows saved marks, draws, pins a note and highlights selected words', async ({ page }) => {
  const base = { workId: 'w', holdingId: 'h', text: null, note: null, color: null, createdAt: '', updatedAt: '' }
  const line = { color: '#1f1f1f', width: 2, tool: 'pen' as const, points: [40, 200, 120, 220] }
  const saved = [
    { ...base, id: 'hl', locator: 'page:1', kind: 'highlight' as const, text: 'Harbor', data: { rects: [[40, 44, 140, 20] as [number, number, number, number]] } },
    { ...base, id: 'pin', locator: 'page:1', kind: 'note' as const, note: 'Tide tables', data: { at: [200, 150] as [number, number] } },
    { ...base, id: 'ink1', locator: 'page:1', kind: 'drawing' as const, data: { strokes: [line] } },
    { ...base, id: 'other', locator: 'page:2', kind: 'highlight' as const, data: { rects: [[40, 44, 60, 20] as [number, number, number, number]] } }
  ]
  await openReader(page)
  await giveBook(page, pdf(), { format: 'pdf', name: 'harbor.pdf', locator: 'page:1', fraction: 0, marks: saved })
  await waitFor(page, (m) => m.type === 'opened')
  // The page shows what was saved on it, and only that.
  const first = await waitFor(page, (m) => m.type === 'ink' && m.page === 1)
  expect(first).toMatchObject({ strokes: [line], changed: false, canUndo: false })
  await expect(page.locator('.pdf-marks.under rect')).toHaveCount(1)
  await expect(page.locator('.pdf-marks.ink path:not([d=""])')).toHaveCount(1)
  await expect(page.locator('.pdf-pin')).toHaveCount(1)

  // Tapping the pin or the highlight tells the app which one, and doesn't turn the page.
  let n = (await messages(page)).length
  await page.locator('.pdf-pin').click()
  await waitFor(page, (m) => m.type === 'markTap' && m.id === 'pin', n)
  const sheet = (await page.locator('.pdf-page').boundingBox())!
  const scale = sheet.width / 300
  // The mouse lands on whole screen pixels, so a spot comes back within about a point of where it was aimed.
  await page.mouse.click(sheet.x + 60 * scale, sheet.y + 54 * scale)
  await waitFor(page, (m) => m.type === 'markTap' && m.id === 'hl', n)

  // With the pen in hand a drag draws a line, in page units, instead of turning the page.
  await send(page, { type: 'markTool', tool: 'pen', color: '#d33a2c', width: 4, fingerDraws: true })
  n = (await messages(page)).length
  await page.mouse.move(sheet.x + 30 * scale, sheet.y + 300 * scale)
  await page.mouse.down()
  await page.mouse.move(sheet.x + 150 * scale, sheet.y + 320 * scale, { steps: 6 })
  await page.mouse.move(sheet.x + 270 * scale, sheet.y + 300 * scale, { steps: 6 })
  await page.mouse.up()
  const drawn = await waitFor(page, (m) => m.type === 'ink' && m.changed, n)
  if (drawn.type !== 'ink') throw new Error('no drawing')
  expect(drawn).toMatchObject({ page: 1, size: [300, 400], canUndo: true, canRedo: false })
  expect(drawn.strokes).toHaveLength(2)
  expect(drawn.strokes[1]).toMatchObject({ color: '#d33a2c', width: 4, tool: 'pen' })
  expect(Math.abs(drawn.strokes[1].points[0] - 30)).toBeLessThan(1.5)
  expect(Math.abs(drawn.strokes[1].points.at(-2)! - 270)).toBeLessThan(1.5)
  expect((await messages(page)).slice(n).some((m) => m.type === 'relocate')).toBe(false)

  // Undo takes the line back, redo returns it, and the eraser removes the saved one.
  n = (await messages(page)).length
  await send(page, { type: 'markStep', dir: 'undo' })
  expect(await waitFor(page, (m) => m.type === 'ink' && m.changed && m.strokes.length === 1, n)).toMatchObject({ canUndo: false, canRedo: true })
  await send(page, { type: 'markStep', dir: 'redo' })
  await waitFor(page, (m) => m.type === 'ink' && m.changed && m.strokes.length === 2, n)
  await send(page, { type: 'markTool', tool: 'eraser', color: '#d33a2c', width: 4, fingerDraws: true })
  n = (await messages(page)).length
  await page.mouse.click(sheet.x + 80 * scale, sheet.y + 210 * scale)
  const erased = await waitFor(page, (m) => m.type === 'ink' && m.changed, n)
  expect(erased.type === 'ink' && erased.strokes.map((s) => s.color)).toEqual(['#d33a2c'])

  // The note tool reports the spot that was tapped.
  await send(page, { type: 'markTool', tool: 'note', color: '#d33a2c', width: 4, fingerDraws: true })
  n = (await messages(page)).length
  await page.mouse.click(sheet.x + 100 * scale, sheet.y + 250 * scale)
  const spot = await waitFor(page, (m) => m.type === 'markPoint', n)
  if (spot.type !== 'markPoint') throw new Error('no spot')
  expect(spot.page).toBe(1)
  expect(Math.abs(spot.at[0] - 100)).toBeLessThan(1.5)
  expect(Math.abs(spot.at[1] - 250)).toBeLessThan(1.5)

  // Back to reading: selected words are offered for highlighting, with where they sit on the page.
  await send(page, { type: 'markTool', tool: 'none', color: '#d33a2c', width: 4, fingerDraws: true })
  n = (await messages(page)).length
  await page.locator('.textLayer span', { hasText: 'Harbor page one' }).selectText()
  await waitFor(page, (m) => m.type === 'selection' && m.text === 'Harbor page one', n)
  await send(page, { type: 'highlightSelection' })
  const made = await waitFor(page, (m) => m.type === 'highlighted', n)
  if (made.type !== 'highlighted') throw new Error('no highlight')
  expect(made).toMatchObject({ locator: 'page:1', text: 'Harbor page one', data: { size: [300, 400] } })
  expect(made.data?.rects).toHaveLength(1)
  expect(made.data!.rects![0][0]).toBeCloseTo(40, -1)

  // The app answers with the new list, and the page shows it; the drawing stays as it was.
  await send(page, { type: 'marks', marks: [...saved.filter((a) => a.kind !== 'drawing'), { ...base, id: 'new', locator: 'page:1', kind: 'highlight', data: made.data }] })
  await expect(page.locator('.pdf-marks.under rect')).toHaveCount(2)
  await expect(page.locator('.pdf-marks.ink path:not([d=""])')).toHaveCount(1)
  // The next page has its own marks.
  n = (await messages(page)).length
  await send(page, { type: 'turn', dir: 'next' })
  expect(await waitFor(page, (m) => m.type === 'ink' && m.page === 2, n)).toMatchObject({ strokes: [], changed: false })
  await expect(page.locator('.pdf-marks.under rect')).toHaveCount(1)
  await expect(page.locator('.pdf-pin')).toHaveCount(0)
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

test('a tap does what its part of the page is set to', async ({ page }) => {
  await openReader(page)
  await giveBook(page, cbz(), { format: 'comic', name: 'taps.cbz', locator: null, fraction: 0 })
  await waitFor(page, (m) => m.type === 'opened' && m.pages === 5)
  // The top strip shows the controls; everything below the left edge goes on.
  const taps = ['menu', 'menu', 'menu', 'prev', 'next', 'next', 'none', 'next', 'next'] as const
  await send(page, { type: 'look', look: { ...LOOK, taps: [...taps] } })
  const box = page.viewportSize()!
  let n = (await messages(page)).length
  await page.mouse.click(box.width / 2, box.height / 2)
  await waitFor(page, (m) => m.type === 'relocate' && m.locator === 'page:2', n)
  n = (await messages(page)).length
  await page.mouse.click(box.width - 20, 20)
  await waitFor(page, (m) => m.type === 'tap', n)
  n = (await messages(page)).length
  await page.mouse.click(20, box.height - 20)
  await page.mouse.click(20, box.height / 2)
  await waitFor(page, (m) => m.type === 'relocate' && m.locator === 'page:1', n)
  expect((await messages(page)).slice(n).filter((m) => m.type === 'tap')).toHaveLength(0)
})

test('goes through a comic panel by panel', async ({ page }) => {
  await openReader(page)
  await giveBook(page, panelComic(), { format: 'comic', name: 'gulls.cbz', locator: null, fraction: 0 })
  await send(page, { type: 'look', look: { ...LOOK, panels: true } })
  await waitFor(page, (m) => m.type === 'opened' && m.pages === 2)
  const light = page.locator('.panel-light')
  await expect(light).toHaveCount(1)
  const left = () => light.evaluate((el) => Math.round(parseFloat((el as HTMLElement).style.left)))
  expect(await left()).toBeLessThan(10)
  // Four panels on the first page: three steps stay on it, the fourth turns to a page of one picture.
  const box = page.viewportSize()!
  let n = (await messages(page)).length
  await page.mouse.click(box.width - 20, box.height / 2)
  await expect.poll(left).toBeGreaterThan(50)
  await send(page, { type: 'turn', dir: 'next' })
  await send(page, { type: 'turn', dir: 'next' })
  expect((await messages(page)).slice(n).some((m) => m.type === 'relocate')).toBe(false)
  await send(page, { type: 'turn', dir: 'next' })
  await waitFor(page, (m) => m.type === 'relocate' && m.locator === 'page:2', n)
  await expect(light).toHaveCount(0)
  await expect(page.locator('img.page')).toBeVisible()
  // Going back opens the page before at its last panel, and switching off shows it whole.
  await send(page, { type: 'turn', dir: 'prev' })
  await expect.poll(left).toBeGreaterThan(50)
  await send(page, { type: 'look', look: { ...LOOK, panels: false } })
  await expect(light).toHaveCount(0)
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

/** What a line of the open chapter says and how it is drawn. */
const line = (page: Page, of = 'p') =>
  page
    .frames()
    .at(-1)!
    .evaluate((sel) => {
      const p = document.querySelector(sel)!
      return { text: p.textContent, font: getComputedStyle(p).fontFamily, loaded: document.fonts.check('16px OpenDyslexic', 'a') && [...document.fonts].some((f) => f.family.includes('OpenDyslexic') && f.status === 'loaded') }
    }, of)
    .catch(() => null)

test('shows a book in the dyslexia font, which the page carries itself', async ({ page }) => {
  await openReader(page)
  await giveBook(page, epub(), { format: 'epub', name: 'lantern.epub', locator: null, fraction: 0 })
  await waitFor(page, (m) => m.type === 'opened')
  expect((await line(page))?.font).not.toContain('OpenDyslexic')
  await send(page, { type: 'look', look: { ...LOOK, font: 'OpenDyslexic' } })
  await expect.poll(async () => await line(page)).toMatchObject({ font: 'OpenDyslexic, serif', loaded: true })
})

test('switches a Chinese book to traditional characters and back, at the same place', async ({ page }) => {
  await openReader(page)
  await giveBook(page, chineseEpub(), { format: 'epub', name: 'harbour.epub', locator: null, fraction: 0 })
  const opened = await waitFor(page, (m) => m.type === 'opened')
  await send(page, { type: 'goto', target: opened.type === 'opened' ? opened.toc[1].href : '' })
  const there = await waitFor(page, (m) => m.type === 'relocate' && m.label === '第二章 头发')
  expect((await line(page))?.text).toBe('皇后在后面说，里面的头发很干净。')

  let n = (await messages(page)).length
  await page.evaluate(CHINESE_JS)
  await send(page, { type: 'look', look: { ...LOOK, chinese: 'traditional' } })
  await waitFor(page, (m) => m.type === 'opened' && m.toc[1].label === '第二章 頭髮', n)
  const same = await waitFor(page, (m) => m.type === 'relocate' && m.label === '第二章 頭髮', n)
  expect(same.type === 'relocate' && there.type === 'relocate' && same.section?.href === there.section?.href).toBe(true)
  await expect.poll(async () => (await line(page))?.text).toBe('皇后在後面說，裏面的頭髮很乾淨。')
  expect(await page.locator('foliate-view').count()).toBe(1)

  n = (await messages(page)).length
  await send(page, { type: 'look', look: LOOK })
  await waitFor(page, (m) => m.type === 'relocate' && m.label === '第二章 头发', n)
  await expect.poll(async () => (await line(page))?.text).toBe('皇后在后面说，里面的头发很干净。')
})
