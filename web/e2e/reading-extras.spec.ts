import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page, name = 'pip') {
  await page.goto('/')
  await page.getByLabel('Username').fill(name)
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

async function openBook(page: Page, title: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library' }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill(title)
  await page.locator('.card-title', { hasText: title }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

const read = (page: Page) => page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()

let refused: string[] = []
test.beforeEach(({ page }) => {
  refused = []
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) refused.push(m.text().slice(0, 300))
  })
})
test.afterEach(() => expect(refused).toEqual([]))

test('reads one word at a time, into the next chapter, and turns to where it got to', async ({ page }) => {
  await signIn(page, 'quill')
  await openBook(page, 'The Drift Net')
  await read(page)
  const status = page.locator('.reader-status')
  await expect(status).toContainText('Part One')
  await page.getByRole('button', { name: 'One word at a time' }).click()
  const speed = page.getByRole('dialog', { name: 'Speed reading' })
  const word = speed.locator('.speed-word')
  await expect(word).toHaveText('Part')
  await speed.getByRole('slider').fill('900')
  await speed.focus()
  await page.keyboard.press('ArrowRight')
  await expect(word).not.toHaveText('Part')
  // To the last word of the chapter, then on.
  for (let i = 0; i < 90; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Space')
  await expect(status).toContainText('Part Two')
  await page.keyboard.press('Space')
  // Stopped, so the words hold still: the hundredth from the start ends a sentence with the part's number.
  for (let i = 0; i < 90; i++) await page.keyboard.press('ArrowLeft')
  await expect(word).toHaveText('Part')
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight')
  await expect(word).toHaveText('2.')
  await page.keyboard.press('Escape')
  await expect(speed).toBeHidden()
  await expect(status).toContainText('Part Two')
})

test('shows the pictures of a book and turns to the page of one', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'The Drift Net')
  await read(page)
  await expect(page.locator('.reader-status')).toContainText('Part')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Pictures in this book' }).click()
  await page.getByRole('button', { name: 'A chart of the bay' }).click()
  await expect.poll(() => page.locator('.picture-open img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(240)
  await page.getByRole('button', { name: 'Go to its page' }).click()
  await expect(page.locator('.reader-status')).toContainText('Part Two')
})

test('makes word starts stand out without changing the page', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'The Lantern')
  await read(page)
  await expect(page.locator('.reader-status')).toContainText('Chapter')
  const painted = () =>
    Promise.all(
      page.frames().map((f) => f.evaluate(() => (CSS as unknown as { highlights?: Map<string, { size: number }> }).highlights?.get('bnx-word-start')?.size ?? 0).catch(() => 0))
    ).then((all) => Math.max(...all))
  expect(await painted()).toBe(0)
  await page.getByRole('button', { name: 'Reading settings' }).click()
  const box = page.getByRole('checkbox', { name: 'Stronger word starts' })
  await box.check()
  await expect.poll(painted).toBeGreaterThan(100)
  await box.uncheck()
  await expect.poll(painted).toBe(0)
})

test('plays background sounds until they are turned off', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'The Lantern')
  await read(page)
  const button = page.getByRole('button', { name: 'Background sounds' })
  await button.click()
  await page.getByRole('radio', { name: 'Rain' }).check()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('radio', { name: 'Off' }).check()
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('says what a book was like and shows its length in words', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'The Lantern')
  await expect(page.getByText(/About [\d,]+ words/)).toBeVisible()
  await page.getByText('What was it like?').click()
  await page.getByRole('button', { name: 'Cosy' }).click()
  await expect(page.getByRole('button', { name: 'Cosy' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel('Pace').selectOption('slow')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Cosy' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Pace')).toHaveValue('slow')
})

test('starts a challenge, ticks a prompt and removes it', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/challenges')
  await expect(page.getByRole('heading', { level: 1, name: 'Challenges' })).toBeVisible()
  await page.getByLabel('Start from').selectOption('letters')
  await page.getByRole('button', { name: 'Start challenge' }).click()
  const card = page.getByRole('region', { name: 'A to Z' })
  await expect(card.getByText('0 of 26 done')).toBeVisible()
  await card.getByRole('button', { name: 'Q', exact: true }).click()
  await card.getByRole('button', { name: 'Mark as done' }).click()
  await expect(card.getByText('1 of 26 done')).toBeVisible()
  await card.getByRole('button', { name: 'Remove challenge' }).click()
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Remove challenge' }).click()
  await expect(page.getByText('No challenges yet.')).toBeVisible()
})

test('skips the opening of a show and counts it played at its ending', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/podcasts')
  await page.locator('.card-title', { hasText: 'Beacon Talk' }).click()
  await page.getByText('Skip the opening and ending').click()
  await page.getByLabel('Seconds to skip at the start').fill('2')
  await page.getByLabel('Seconds to skip at the end').fill('1')
  await page.getByRole('button', { name: 'Save' }).last().click()
  await expect(page.getByText('Saved')).toBeVisible()
  await page.getByRole('button', { name: 'Play Keeping watch' }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  const at = async () => Number(await player.getByRole('slider', { name: 'Position' }).inputValue())
  await expect.poll(at).toBeGreaterThanOrEqual(2)
  await expect(player.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 10_000 })
  expect(await at()).toBeLessThan(6)
  await page.reload()
  await expect(page.locator('.episode', { hasText: 'Keeping watch' }).getByRole('button', { name: 'Mark unplayed' })).toBeVisible()
})

test('blurs covers until they are pointed at', async ({ page }) => {
  await signIn(page, 'quill')
  await page.goto('/#/preferences')
  const saved = page.waitForResponse((r) => r.url().endsWith('/me/preferences') && r.request().method() === 'PUT')
  await page.getByRole('checkbox', { name: 'Blur covers' }).check()
  await saved
  await expect(page.locator('html')).toHaveClass(/blur-covers/)
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/blur-covers/)
  await page.getByRole('checkbox', { name: 'Blur covers' }).uncheck()
  await expect(page.locator('html')).not.toHaveClass(/blur-covers/)
})

test('checks a shelf and finds what is missing', async ({ page }) => {
  await signIn(page, 'reader')
  await page.goto('/#/physical')
  await page.getByLabel('Shelf to check').selectOption({ label: 'Loft · Rack' })
  const check = page.locator('.stocktake')
  await check.getByRole('textbox').fill('9780306406157')
  await check.getByRole('textbox').press('Enter')
  await expect(check.getByText('1 scanned')).toBeVisible()
  await check.getByRole('button', { name: 'Compare with the shelf' }).click()
  await expect(check.getByText('Not in the library')).toBeVisible()
  await check.getByRole('button', { name: 'Harbor Notes: it is here' }).click()
  await expect(check.getByText('In place (1)')).toBeVisible()
  await expect(check.getByText('Missing', { exact: true })).toBeHidden()
})

test('turns pages by itself, on colours a person chose', async ({ page }) => {
  await signIn(page, 'quill')
  await openBook(page, 'The Drift Net')
  await read(page)
  const status = page.locator('.reader-status')
  await expect(status).toContainText('%')
  await page.getByRole('button', { name: 'Reading settings' }).click()
  await page.getByText('Your own', { exact: true }).click()
  await page.getByLabel('Page colour').fill('#102030')
  await page.getByLabel('Text colour').fill('#f0e8d8')
  await expect(page.locator('.reader-stage')).toHaveCSS('background-color', 'rgb(16, 32, 48)')
  await page.getByRole('button', { name: 'Reading settings' }).click()

  await page.getByRole('button', { name: 'Comfort' }).click()
  const menu = page.getByRole('group', { name: 'Comfort' })
  const box = (await menu.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await menu.getByRole('slider', { name: /Turn pages by itself/ }).fill('5')
  const before = await status.textContent()
  await menu.getByRole('button', { name: 'Start turning' }).click()
  await expect(status).not.toHaveText(before!, { timeout: 12_000 })
  await menu.getByRole('button', { name: 'Stop turning' }).click()
})

test('marks a passage in a chosen style, goes to a printed page and shows the time', async ({ page }) => {
  await signIn(page, 'quill')
  await openBook(page, 'The Drift Net')
  await read(page)
  const status = page.locator('.reader-status')
  await expect(status).toContainText('Part')

  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByLabel('Go to printed page').fill('10')
  await page.locator('.page-jump').getByRole('button').click()
  await expect(status).toContainText('Part Two')
  await expect(status).toContainText('page 9')

  await page.getByRole('button', { name: 'Highlights' }).click()
  await page.locator('.reader-panel').getByRole('button', { name: 'Underline' }).click()
  // The book's frame is behind a closed boundary, so the words are selected from inside it.
  for (const frame of page.frames().slice(1)) await frame.evaluate(() => document.querySelector('h1') && getSelection()!.selectAllChildren(document.querySelector('h1')!))
  await page.getByRole('button', { name: 'Highlight selection', exact: true }).click()
  const saved = page.locator('.note')
  await expect(saved).toHaveCount(1)
  await expect(saved.getByRole('button', { name: 'Underline' })).toHaveAttribute('aria-pressed', 'true')
  await saved.getByRole('button', { name: 'Wavy line' }).click()
  await saved.getByRole('button', { name: 'Green' }).click()
  await expect(saved.getByRole('button', { name: 'Green' })).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('button', { name: 'Comfort' }).click()
  await page.getByLabel('Show the time').check()
  await expect(page.locator('.reader-clock')).toBeVisible()
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/marks.png` : test.info().outputPath('marks.png') })

  // Kept on the server, style and all.
  await page.reload()
  await page.getByRole('button', { name: 'Highlights' }).click()
  await expect(saved.getByRole('button', { name: 'Wavy line' })).toHaveAttribute('aria-pressed', 'true')
  await saved.getByRole('button', { name: 'Delete' }).click()
  await expect(saved).toHaveCount(0)
})

test('a lens shows the part of a comic page under the pointer', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'Tides')
  await read(page)
  await page.getByRole('button', { name: 'Magnifier' }).click()
  await page.locator('.spread img').first().hover()
  const lens = page.locator('.magnifier')
  await expect(lens).toBeVisible()
  await expect(lens).toHaveCSS('background-image', /^url\(/)
  // Drawn, not refused by the page's own rules: those refusals fail the test at its end.
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/lens.png` : test.info().outputPath('lens.png') })
  await page.getByRole('button', { name: 'Magnifier' }).click()
  await expect(lens).toHaveCount(0)
})

test('opens a Markdown file as a book, with its chapters', async ({ page }) => {
  await signIn(page, 'quill')
  await openBook(page, 'Mooring Notes')
  await read(page)
  await expect(page.locator('.reader-status')).toContainText('Ropes')
  const text = async () => (await Promise.all(page.frames().slice(1).map((f) => f.evaluate(() => document.body?.innerHTML ?? '').catch(() => '')))).join('')
  await expect.poll(text).toContain('<strong>bowline</strong>')
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/document.png` : test.info().outputPath('document.png') })
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.locator('.reader-panel').getByText('Anchors').click()
  await expect(page.locator('.reader-status')).toContainText('Anchors')
})
