import { expect, test, type Frame, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('lexi')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

async function openLantern(page: Page) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('The Lantern')
  await page.locator('.card-title', { hasText: 'The Lantern' }).click()
  // Earlier tests leave a saved place: start each test at the top of chapter one.
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toContainText('%')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter One' }).click()
  await expect(page.locator('.reader-status')).toContainText('Chapter One')
}

/** The chapter frame holding some text. */
async function chapter(page: Page, text: string): Promise<Frame> {
  for (let i = 0; i < 50; i++) {
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue
      if (await f.evaluate((t) => document.body?.textContent?.includes(t) ?? false, text).catch(() => false)) return f
    }
    await page.waitForTimeout(100)
  }
  throw new Error(`No chapter with ${text}`)
}

/** Selects the first whole occurrence of a word in a chapter. */
async function selectWord(frame: Frame, word: string) {
  await frame.evaluate((w) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = n.textContent!.indexOf(w)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(n, at)
      range.setEnd(n, at + w.length)
      const sel = document.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      return
    }
  }, word)
}

test.beforeEach(async ({ page }) => {
  // Headless browsers have no voices: a stand-in "speaks" each sentence at once and keeps a list.
  await page.addInitScript(() => {
    const spoken: string[] = []
    Object.assign(window, { __spoken: spoken })
    class FakeUtterance {
      onend: (() => void) | null = null
      onerror: ((e: { error: string }) => void) | null = null
      voice: unknown = null
      lang = ''
      rate = 1
      constructor(readonly text: string) {}
    }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: FakeUtterance })
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => [],
        addEventListener() {},
        removeEventListener() {},
        cancel() {},
        speak(u: FakeUtterance) {
          spoken.push(u.text)
          setTimeout(() => u.onend?.(), 30)
        }
      }
    })
  })
  await signIn(page)
})

test('looks up a word, saves it and exports flashcards', async ({ page }) => {
  await openLantern(page)
  const frame = await chapter(page, 'quiet lantern story')
  await selectWord(frame, 'lantern')
  await page.getByRole('button', { name: 'Define' }).click()
  const panel = page.locator('.reader-panel')
  await expect(panel).toContainText('A case with a light inside, carried by hand.')
  await expect(panel).toContainText('Sample dictionary')
  await expect(panel.locator('.lookup-context')).toContainText('Paragraph 1 of the quiet lantern story')
  await panel.getByRole('button', { name: 'Save to vocabulary' }).click()
  await expect(panel.getByRole('button', { name: 'Saved' })).toBeDisabled()

  // No translation server in the tests: the panel says how to set one up.
  await page.getByRole('button', { name: 'Translate' }).click()
  await expect(panel).toContainText("Translation isn't set up on this server")

  await page.getByRole('link', { name: 'Back to book' }).click()
  await page.getByRole('link', { name: 'Vocabulary' }).click()
  const row = page.locator('.vocab-table tbody tr', { hasText: 'lantern' })
  await expect(row).toContainText('A case with a light inside')
  await expect(row).toContainText('The Lantern')
  await row.getByRole('combobox').selectOption('learning')
  await expect(page.getByRole('link', { name: 'Anki deck (.apkg)' })).toHaveAttribute('href', /vocabulary\/export\?format=apkg&state=new%2Clearning/)
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Anki deck (.apkg)' }).click()
  expect((await download).suggestedFilename()).toMatch(/^vocabulary-\d{4}-\d\d-\d\d\.apkg$/)
})

test('opens a note in a pop-up, and moves with the ruler and keys', async ({ page }) => {
  await openLantern(page)
  await page.keyboard.press('t')
  await page.getByRole('button', { name: 'Chapter Two' }).click()
  await expect(page.locator('.reader-status')).toContainText('Chapter Two')
  const frame = await chapter(page, 'harbor bell rang')
  await frame.locator('a[href="#n1"]').click()
  const note = page.getByRole('dialog', { name: 'Note' })
  await expect(note).toBeVisible()
  await expect(note.locator('foliate-view')).toBeAttached()
  // The pop-up shows the note itself.
  await chapter(page, 'older than the town')
  await note.getByRole('button', { name: 'Close' }).click()
  await expect(note).toBeHidden()

  await page.getByRole('button', { name: 'Ruler' }).click()
  await expect(page.locator('.ruler-band')).toBeVisible()
  const before = await page.locator('.ruler-band').boundingBox()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect.poll(async () => (await page.locator('.ruler-band').boundingBox())!.y).toBeGreaterThan(before!.y)
  await page.keyboard.press('u')
  await expect(page.locator('.ruler')).toHaveCount(0)
})

test('reads aloud a sentence at a time from the page on screen', async ({ page }) => {
  await openLantern(page)
  await page.getByRole('button', { name: 'Read aloud' }).click()
  const bar = page.getByRole('region', { name: 'Read aloud' })
  await expect(bar).toBeVisible()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.length)).toBeGreaterThan(3)
  const spoken = await page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken)
  expect(spoken[0]).toBe('Chapter One')
  expect(spoken[1]).toBe('Paragraph 1 of the quiet lantern story, written to fill several pages of text.')
  await bar.getByRole('button', { name: 'Pause' }).click()
  await expect(bar.getByRole('button', { name: 'Play' })).toBeVisible()
  await bar.getByRole('button', { name: 'Stop' }).click()
  await expect(bar).toBeHidden()
})

test('rebinds a key, switches to e-ink and shows the language choice', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('link', { name: 'Preferences' }).click()
  const nextRow = page.locator('tr', { hasText: 'Next page' })
  await nextRow.getByRole('button', { name: 'Add key' }).click()
  await page.keyboard.press('j')
  await expect(nextRow.locator('kbd', { hasText: 'J' })).toBeVisible()
  await page.getByLabel('E-ink mode').check()
  await expect(page.locator('html')).toHaveClass(/eink/)
  await expect(page.getByRole('combobox', { name: 'Language of the app' }).locator('option', { hasText: 'Español' })).toHaveCount(1)

  await openLantern(page)
  const status = page.locator('.reader-status')
  const start = await status.textContent()
  await page.keyboard.press('j')
  await expect(status).not.toHaveText(start ?? '')
})

test('shows the app in Spanish', async ({ page, request }) => {
  const session = await (await request.post('/api/v2/login', { data: { username: 'ines', password: 'turn the page' } })).json()
  await page.evaluate(({ token, user }) => {
    localStorage.setItem('biblionox.token', token)
    localStorage.setItem('biblionox.user', JSON.stringify(user))
    localStorage.setItem('biblionox.locale', 'es')
  }, session)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Inicio' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'es')
  await expect(page.getByRole('link', { name: 'Vocabulario' })).toBeVisible()
})
