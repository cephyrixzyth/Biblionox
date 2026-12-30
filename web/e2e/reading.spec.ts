import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

async function openBook(page: Page, title: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill(title)
  await page.locator('.card-title', { hasText: title }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

// Everything the readers and the player do must fit the app's content policy.
let refused: string[] = []
test.beforeEach(async ({ page }) => {
  refused = []
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) refused.push(m.text().slice(0, 300))
  })
  await signIn(page)
})
test.afterEach(() => expect(refused).toEqual([]))

test('library shows format chips and the shelf location', async ({ page }) => {
  await openBook(page, 'The Lantern')
  await expect(page.getByText('Study, shelf B3')).toBeVisible()
  await expect(page.locator('.chips').first()).toContainText('Ebook')
  await expect(page.locator('.chips').first()).toContainText('Print')
})

test('reads an EPUB, keeps the place and offers to resume', async ({ page }) => {
  await openBook(page, 'The Lantern')
  // Another test may have this book open already, so start from its first chapter by name.
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  const status = page.locator('.reader-status')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter One' }).click()
  await expect(status).toContainText('Chapter One')
  if (!(await page.getByRole('button', { name: 'Chapter Two' }).isVisible())) await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter Two' }).click()
  await expect(status).toContainText('Chapter Two')
  await page.getByRole('button', { name: 'Search in book' }).click()
  await page.locator('.reader-panel input[type=search]').fill('harbor bell')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.locator('.reader-panel li').first()).toContainText('harbor bell')
  // Progress is saved within a few seconds; leaving the reader flushes it at once.
  await page.getByRole('link', { name: 'Back to book' }).click()
  await page.reload()
  await expect(page.getByRole('link', { name: /Resume at \d+%/ })).toBeVisible()
})

test('on a phone the reader keeps its tools on one row, and all of them can be reached', async ({ page }) => {
  await openBook(page, 'The Lantern')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('link', { name: /^(Read|Resume)/ }).first().click()
  await expect(page.locator('.reader-status')).toContainText('Chapter')
  expect((await page.locator('.reader-tools').boundingBox())!.height).toBeLessThan(60)
  await page.getByRole('button', { name: 'Reading settings' }).click()
  await expect(page.getByRole('heading', { name: 'Reading settings' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reading settings' })).toBeInViewport()
})

test('reads a PDF page by page and searches it', async ({ page }) => {
  await openBook(page, 'Harbor Notes')
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 2')
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 2 of 2')
  await page.getByRole('searchbox', { name: 'Search in book' }).fill('harbor')
  await page.getByRole('searchbox', { name: 'Search in book' }).press('Enter')
  await page.locator('.reader-panel').getByRole('button', { name: 'Page 1 of 2' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 2')
})

test('highlights, pins a note and draws on a PDF, and keeps them', async ({ page }) => {
  await openBook(page, 'Harbor Notes')
  // The test before this one may have left the book part read.
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toHaveText(/Page \d of 2/)
  await page.getByRole('button', { name: 'Previous page' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 2')
  const sheet = page.locator('.pdf-page')
  const surface = page.getByRole('img', { name: 'Drawing on this page' })
  await page.getByRole('button', { name: 'Mark up' }).click()
  const tools = page.getByRole('toolbar', { name: 'Mark up' })

  // Highlight: select the words on the page, then choose the tool.
  await sheet.locator('.textLayer span', { hasText: 'Harbor page one' }).selectText()
  await tools.getByRole('button', { name: 'Highlight' }).click()
  await expect(sheet.locator('.pdf-marks.under rect')).toHaveCount(1)
  await tools.getByRole('button', { name: 'Highlight' }).click()

  // A note pinned to a spot on the page.
  await tools.getByRole('button', { name: 'Pin a note' }).click()
  await surface.click({ position: { x: 60, y: 200 } })
  await page.getByRole('dialog', { name: 'Pinned note' }).getByLabel('Note').fill('Check the tide tables')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('button', { name: 'Note: Check the tide tables' })).toBeVisible()

  // Two pen lines, one erased, the erasing undone, then one line removed again.
  await tools.getByRole('button', { name: 'Pen' }).click()
  const box = (await surface.boundingBox())!
  const draw = async (y: number) => {
    await page.mouse.move(box.x + 40, box.y + y)
    await page.mouse.down()
    await page.mouse.move(box.x + 90, box.y + y + 15, { steps: 5 })
    await page.mouse.move(box.x + 140, box.y + y, { steps: 5 })
    await page.mouse.up()
  }
  await draw(260)
  await draw(300)
  await expect(surface).toHaveAttribute('data-strokes', '2')
  await tools.getByRole('button', { name: 'Eraser' }).click()
  await page.mouse.click(box.x + 40, box.y + 300)
  await expect(surface).toHaveAttribute('data-strokes', '1')
  await tools.getByRole('button', { name: 'Undo' }).click()
  await expect(surface).toHaveAttribute('data-strokes', '2')
  await tools.getByRole('button', { name: 'Marker' }).click()
  await draw(340)
  await expect(surface).toHaveAttribute('data-strokes', '3')
  await expect(sheet.locator('.pdf-marks.under path')).toHaveCount(2)

  // The other page has none of it, and turning back brings it all back.
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 2 of 2')
  await expect(surface).toHaveAttribute('data-strokes', '0')
  await expect(sheet.locator('.pdf-marks.under rect')).toHaveCount(0)

  // After a reload everything comes back from the server.
  await page.reload()
  await expect(page.locator('.reader-status')).toHaveText('Page 2 of 2')
  await page.getByRole('button', { name: 'Previous page' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 2')
  await expect(surface).toHaveAttribute('data-strokes', '3')
  await expect(sheet.locator('.pdf-marks.under rect')).toHaveCount(1)
  await page.getByRole('button', { name: 'Note: Check the tide tables' }).click()
  await expect(page.getByRole('dialog', { name: 'Pinned note' }).getByLabel('Note')).toHaveValue('Check the tide tables')
  await page.getByRole('dialog', { name: 'Pinned note' }).getByRole('button', { name: 'Close' }).click()

  // The list of everything marked in the book.
  await page.getByRole('button', { name: 'Notes', exact: true }).click()
  const list = page.getByRole('complementary', { name: 'Notes' })
  await expect(list.locator('li.note')).toHaveCount(3)
  await expect(list.getByText('Harbor page one')).toBeVisible()
  await list.locator('li.note', { hasText: 'Drawing' }).getByRole('button', { name: 'Delete' }).click()
  await expect(surface).toHaveAttribute('data-strokes', '0')
  await expect(list.locator('li.note')).toHaveCount(2)
})

test('downloads a PDF copy with its marks, and opens a mark from the list of highlights', async ({ page }) => {
  // The test before this one left a highlight and a pinned note on page 1.
  await openBook(page, 'Harbor Notes')
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toHaveText(/Page \d of 2/)
  await page.getByRole('button', { name: 'Notes', exact: true }).click()
  const [copy] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download a copy with notes' }).click()])
  // WebKit's test build reports the name with underscores where the page asked for spaces.
  expect(copy.suggestedFilename()).toMatch(/^harbor[ _]\(with[ _]notes\)\.pdf$/)
  // What is in the copy is checked in the server's tests; here, that a PDF arrives.
  expect(readFileSync(await copy.path()).subarray(0, 5).toString('latin1')).toBe('%PDF-')

  // Leave the book on page 2, so opening a mark on page 1 has somewhere to go.
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 2 of 2')
  await page.goto('/#/annotations')
  const note = page.locator('.tools-annotation', { hasText: 'Check the tide tables' })
  await note.getByRole('button', { name: 'Open in the book' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 2')
  await expect(page.getByRole('dialog', { name: 'Pinned note' }).getByLabel('Note')).toHaveValue('Check the tide tables')
})

test('reads a comic in two-page, right-to-left and long-strip layouts', async ({ page }) => {
  await openBook(page, 'Tides')
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 5')
  await page.getByRole('button', { name: 'Reading settings' }).click()
  await page.getByLabel('Two pages, cover alone').check()
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.spread img')).toHaveCount(2)
  await expect(page.locator('.reader-status')).toHaveText('Page 2 of 5')
  await page.getByLabel('Right to left').check()
  // In right-to-left the first image on screen is the later page.
  await expect(page.locator('.spread img').first()).toHaveAttribute('alt', 'Page 3 of 5')
  await page.getByLabel('Trim borders').check()
  await expect(page.locator('.spread img').first()).toHaveAttribute('src', /^blob:/)
  await page.getByLabel('Long strip').check()
  await expect(page.locator('.strip img')).toHaveCount(5)
})

test('reads a comic panel by panel', async ({ page }) => {
  await openBook(page, 'Gulls')
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 2')
  await page.keyboard.press('p')
  const where = page.locator('.comic-panel [role=status]')
  await expect(where).toHaveText('Page 1 of 2, panel 1 of 4')
  for (const n of [2, 3, 4]) {
    await page.keyboard.press('ArrowRight')
    await expect(where).toHaveText(`Page 1 of 2, panel ${n} of 4`)
  }
  // The panel on screen fills it, one way or the other.
  await expect
    .poll(async () => {
      const [frame, panel] = await Promise.all([page.locator('.comic-panel').boundingBox(), page.locator('.comic-panel-light').boundingBox()])
      return Math.max(panel!.width / frame!.width, panel!.height / frame!.height)
    })
    .toBeGreaterThan(0.9)
  // The next page is one picture, shown whole.
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.reader-status')).toHaveText('Page 2 of 2')
  await expect(page.locator('.comic-panel')).toHaveCount(0)
})

test('reads a CBR, which the server repacks, and saves it for offline reading', async ({ page }) => {
  await openBook(page, 'Waves')
  await page.getByRole('button', { name: 'Save for offline' }).click()
  await expect(page.getByRole('button', { name: 'Remove offline copy' })).toBeVisible()
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 4')
  // Pages come in natural order: w10 is last.
  await page.getByRole('button', { name: 'Next page' }).click()
  await page.getByRole('button', { name: 'Next page' }).click()
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 4 of 4')
})

test('plays an audiobook in the mini-player across pages', async ({ page }) => {
  await openBook(page, 'Chorus')
  await page.getByRole('button', { name: 'Listen' }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await expect(player).toBeVisible()
  await expect(player.getByRole('combobox').first()).toContainText('chorus-02')
  await page.getByRole('link', { name: 'Home' }).click()
  await expect(player).toBeVisible()
  await player.getByRole('button', { name: 'Forward 30 seconds' }).click()
  await expect(player.locator('.mp-time')).toContainText('0:12 / 0:12')
})

test('command palette finds a book', async ({ page }) => {
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search books, pages and actions' }).fill('harbor')
  await page.getByRole('option', { name: /Harbor Notes/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Harbor Notes' })).toBeVisible()
})
