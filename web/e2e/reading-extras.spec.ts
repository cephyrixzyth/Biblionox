import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page, name = 'pip') {
  await page.goto('/')
  await page.getByLabel('Username').fill(name)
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
  // The list shows the choice once it is saved; a reload before that would drop it.
  await expect(page.getByLabel('Pace')).toHaveValue('slow')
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
  let kept = 0
  page.on('requestfinished', (r) => void (r.method() === 'PATCH' && /\/annotations\//.test(r.url()) && kept++))
  // A slow save: the colour picked before it is done must not bring the old line back.
  await page.route(/\/annotations\//, async (r) => {
    if (r.request().method() === 'PATCH') await new Promise((done) => setTimeout(done, 500))
    await r.continue()
  })
  await saved.getByRole('button', { name: 'Wavy line' }).click()
  await saved.getByRole('button', { name: 'Green' }).click()
  await expect(saved.getByRole('button', { name: 'Green' })).toHaveAttribute('aria-pressed', 'true')
  await expect(saved.getByRole('button', { name: 'Wavy line' })).toHaveAttribute('aria-pressed', 'true')
  // Both saves have been answered before the page is left.
  await expect.poll(() => kept).toBe(2)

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

test('warms the page, and opens the app at the last book when asked', async ({ page }) => {
  await signIn(page, 'quill')
  await openBook(page, 'Mooring Notes')
  await read(page)
  // The test before this one may have left the book part read.
  await expect(page.locator('.reader-status')).toContainText(/Ropes|Anchors/)
  await page.getByRole('button', { name: 'Comfort' }).click()
  await page.getByLabel('Warm tint').fill('40')
  await expect(page.locator('.warmth')).toHaveCSS('opacity', '0.4')
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/warm.png` : test.info().outputPath('warm.png') })
  await page.getByLabel('Warm tint').fill('0')
  await expect(page.locator('.warmth')).toHaveCount(0)

  await page.goto('/#/preferences')
  await page.getByLabel('Open the app at the last book I read here').check()
  await page.goto('about:blank')
  await page.goto('/')
  await expect(page.locator('.reader-title')).toHaveText('Mooring Notes')
  const book = new URL(page.url()).hash
  await page.goto('/#/library')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  // Left the moment it opens again, when the book is there but no page of it is drawn.
  await page.evaluate(async (link) => {
    location.hash = link
    const { port1, port2 } = new MessageChannel()
    await new Promise<void>((done) => {
      port1.onmessage = () => ((document.querySelector('foliate-view') as unknown as { renderer?: object } | null)?.renderer ? done() : port2.postMessage(0))
      port2.postMessage(0)
    })
    location.hash = '#/preferences'
  }, book)
  await page.getByLabel('Open the app at the last book I read here').uncheck()

  await page.goto('/#/appearance')
  await page.getByLabel('Change theme by the clock').check()
  await page.getByLabel('Theme for these hours').selectOption('claret')
  await page.getByLabel('From', { exact: true }).fill('00:00')
  await page.getByLabel('Until').fill('23:59')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'claret')
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/night.png` : test.info().outputPath('night.png') })
})

test('plays with big buttons, and goes back from a jump', async ({ page }) => {
  await signIn(page, 'quill')
  await openBook(page, 'The Keeper')
  await page.getByRole('button', { name: /^(Listen|Play)/ }).first().click()
  await page.goto('/#/player')
  await page.getByRole('slider', { name: 'Position' }).fill('200')
  await expect(page.getByRole('button', { name: /^Back to 0:0/ })).toBeVisible()
  await page.getByRole('button', { name: 'Big buttons' }).click()
  const big = page.getByRole('dialog', { name: 'Big buttons' })
  await expect(big.getByRole('button', { name: 'Previous chapter' })).toBeVisible()
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/big.png` : test.info().outputPath('big.png') })
  await big.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: /^Back to 0:0/ }).click()
  await expect(page.locator('.mp-time')).toContainText(/^0:[01]/)
})

test('keeps shelves inside shelves, and shows the room used', async ({ page }) => {
  await signIn(page, 'reader')
  await page.goto('/#/shelves')
  await page.getByLabel('Name', { exact: true }).fill('Coastal places')
  await page.getByRole('button', { name: 'Create shelf' }).click()
  await expect(page.getByRole('heading', { name: 'Coastal places' })).toBeVisible()
  await page.goto('/#/shelves')
  await page.getByLabel('Name', { exact: true }).fill('Harbour towns')
  await page.getByLabel('Inside').selectOption('Coastal places')
  await page.getByRole('button', { name: 'Create shelf' }).click()
  // Making a shelf opens it, so the way back up is taken from there.
  await expect(page.getByRole('heading', { name: 'Harbour towns' })).toBeVisible()
  await page.getByRole('main').getByRole('link', { name: 'Coastal places' }).click()
  await expect(page.getByRole('region', { name: 'Shelves inside' }).getByRole('link', { name: /Harbour towns/ })).toBeVisible()
  await page.goto('/#/storage')
  await expect(page.getByRole('table', { name: 'By kind' })).toContainText('Ebook')
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/storage.png` : test.info().outputPath('storage.png') })
})

test.describe('without the offline copy', () => {
  // In WebKit, requests go past the made-up answers once the offline copy has taken over the page.
  test.use({ serviceWorkers: 'block' })

  test("shows an author's picture, life and prizes", async ({ page }) => {
    await signIn(page, 'reader')
    // The answer is made up here: nothing outside is asked.
    await page.route('**/api/v2/authors/*/profile', (r) => r.fulfill({ json: { profile: { life: 'Wrote of the sea, and kept a light.\n\nLived by it for forty years.', born: '1901', died: '1980', picture: true, source: 'https://openlibrary.org/authors/OL1A', awards: [{ en: 'Tide Prize', es: null, year: 1950 }] } } }))
    await page.route('**/api/v2/authors/*/picture*', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="220"><rect width="160" height="220" fill="#789"/></svg>' }))
    await page.goto('/#/authors')
    await page.locator('.people-grid a').first().click()
    await page.getByRole('button', { name: 'Find their picture and life' }).click()
    await expect(page.getByText('Lived by it for forty years.')).toBeVisible()
    await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/author.png` : test.info().outputPath('author.png') })
  })
})

test("sets a child's limits and gives a sticker, and the child's book closes", async ({ page, request }) => {
  const { token } = await (await request.post('/api/v2/login', { data: { username: 'reader', password: 'turn the page' } })).json()
  const headers = { Authorization: `Bearer ${token}` }
  const made = await request.post('/api/v2/admin/users', { headers, data: { username: 'sprout', password: 'read a little', role: 'user', access: { maxAgeRating: 18 } } })
  expect(made.ok()).toBe(true)
  await signIn(page, 'reader')
  await page.goto('/#/family')
  const child = page.getByRole('region', { name: 'sprout' })
  await child.getByRole('radio', { name: '🦊' }).check()
  await child.getByLabel('A few words with it').fill('Clever reading')
  await child.getByRole('button', { name: 'Give the sticker' }).click()
  await child.getByLabel('Close the books at bedtime').check()
  // Bedtime all day, but for one minute, whatever the clock says here.
  await child.getByLabel('From').fill('00:00')
  await child.getByLabel('Until', { exact: true }).fill('23:59')
  await child.getByRole('button', { name: 'Save' }).click()
  await expect(child.getByRole('status')).toHaveText('Saved')
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/family.png` : test.info().outputPath('family.png'), fullPage: true })
  await page.evaluate(() => localStorage.clear())
  await page.goto('/')
  await page.reload()
  await page.getByLabel('Username').fill('sprout')
  await page.getByLabel('Password', { exact: true }).fill('read a little')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Your stickers' })).toContainText('Clever reading')
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/stickers.png` : test.info().outputPath('stickers.png') })
  await openBook(page, 'The Lantern')
  await page.getByRole('link', { name: /^(Read|Continue)/ }).first().click()
  await expect(page.getByRole('alertdialog')).toContainText("It's bedtime")
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/gate.png` : test.info().outputPath('gate.png') })
})

test('finds a page by its small picture, and trims the margins of a PDF', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'Harbor Notes')
  await read(page)
  await expect(page.locator('.reader-status')).toContainText('of 2')
  await page.getByRole('button', { name: 'Pages', exact: true }).click()
  const grid = page.getByRole('complementary', { name: 'Pages' })
  await expect(grid.locator('img')).toHaveCount(2)
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/pages.png` : test.info().outputPath('pages.png') })
  await grid.getByRole('button', { name: 'Page 2 of 2' }).click()
  await expect(page.locator('.reader-status')).toContainText('Page 2 of 2')
  await grid.getByRole('button', { name: 'Page 1 of 2' }).click()
  await page.getByRole('button', { name: 'Pages', exact: true }).click()
  const paper = page.locator('.pdf-page canvas').first()
  const before = (await paper.boundingBox())!.width
  await page.getByRole('button', { name: 'Trim margins' }).click()
  await expect.poll(async () => (await paper.boundingBox())!.width).toBeGreaterThan(before * 1.1)
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/trim.png` : test.info().outputPath('trim.png') })
  await page.getByRole('button', { name: 'Trim margins' }).click()
  await expect.poll(async () => Math.round((await paper.boundingBox())!.width)).toBe(Math.round(before))
})

test('puts a paper grain behind the words of a book', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'The Lantern')
  await read(page)
  await expect(page.locator('.reader-status')).not.toBeEmpty()
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Page grain').selectOption('paper')
  const grain = () => page.evaluate(() => {
    const root = (document.querySelector('foliate-view') as unknown as { renderer: HTMLElement }).renderer
    return [...root.shadowRoot?.querySelectorAll('#background *') ?? []].some((e) => getComputedStyle(e).backgroundImage.startsWith('url("data:'))
  })
  // The page's own background is drawn when a chapter loads.
  const frames = async () => (await Promise.all(page.frames().slice(1).map((f) => f.evaluate(() => getComputedStyle(document.documentElement).backgroundImage).catch(() => '')))).some((b) => b.startsWith('url("data:'))
  await expect.poll(async () => (await grain()) || (await frames())).toBe(true)
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/grain.png` : test.info().outputPath('grain.png') })
  await page.getByLabel('Page grain').selectOption('none')
})

test('goes back to where a jump started, and hides everything but the page', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'The Lantern')
  await read(page)
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.locator('.reader-panel').getByRole('button').last().click()
  const back = page.getByRole('button', { name: /^Back to \d+%$/ })
  await expect(back).toBeVisible()
  await back.click()
  await expect(back).toHaveCount(0)
  await page.getByRole('button', { name: 'Hide the bar' }).click()
  await expect(page.getByRole('link', { name: 'Back to book' })).toHaveCount(0)
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/bare.png` : test.info().outputPath('bare.png') })
  await page.getByRole('button', { name: 'Show the bar' }).click()
  await expect(page.getByRole('link', { name: 'Back to book' })).toBeVisible()
})

test('downloads what is yours', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/account')
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download my data' }).click()])
  expect(file.suggestedFilename()).toMatch(/^biblionox-\d{4}-\d\d-\d\d\.json$/)
})

test('sums up a sitting when the book is closed', async ({ page, request }) => {
  await signIn(page, 'quill')
  await openBook(page, 'Mooring Notes')
  await read(page)
  await expect(page.locator('.reader-status')).not.toBeEmpty()
  const workId = page.url().match(/read\/([0-9a-f-]{36})/)![1]
  const { token } = await (await request.post('/api/v2/login', { data: { username: 'quill', password: 'turn the page' } })).json()
  const logged = await request.post(`/api/v2/journal/works/${workId}/sessions`, { headers: { Authorization: `Bearer ${token}` }, data: { minutes: 23 } })
  expect(logged.ok()).toBe(true)
  await page.getByRole('link', { name: 'Back to book' }).click()
  const note = page.getByRole('region', { name: 'This sitting' })
  await expect(note).toContainText('23 min')
  await note.getByRole('button', { name: 'Gripped' }).click()
  await expect(note.getByRole('button', { name: 'Gripped' })).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/sitting.png` : test.info().outputPath('sitting.png') })
  await note.getByRole('button', { name: 'Close' }).click()
  await expect(note).toHaveCount(0)
})

test('a tap on the page turns it, or shows the bar, as set', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/preferences')
  await page.getByLabel('What a tap on the page does').selectOption('onehand')
  await expect(page.getByRole('button', { name: 'Middle: On' })).toBeVisible()
  await page.locator('.tap-page').screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/taps.png` : test.info().outputPath('taps.png') })
  await openBook(page, 'The Lantern')
  await read(page)
  const place = () => page.evaluate(() => (document.querySelector('foliate-view') as unknown as { lastLocation?: { cfi?: string } } | null)?.lastLocation?.cfi ?? '')
  await expect.poll(place).not.toBe('')
  const start = await place()
  const box = (await page.locator('.reader-host').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6)
  await expect.poll(place).not.toBe(start)
  await page.waitForTimeout(600)
  await page.mouse.click(box.x + 20, box.y + box.height * 0.6)
  await expect.poll(place).toBe(start)
  await page.waitForTimeout(600)
  await page.mouse.click(box.x + box.width / 2, box.y + 10)
  await expect(page.getByRole('link', { name: 'Back to book' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Show the bar' }).click()
  await page.goto('/#/preferences')
  await page.getByLabel('What a tap on the page does').selectOption('off')
})

test('opens two books side by side, each in a reader of its own', async ({ page }) => {
  await signIn(page, 'quill')
  await openBook(page, 'The Drift Net')
  await page.getByRole('link', { name: 'Beside another book' }).click()
  const first = page.frameLocator('iframe[title="First book"]')
  await expect(first.locator('.reader-title')).toHaveText('The Drift Net')
  await page.getByLabel('Find a book').fill('lantern')
  await page.getByRole('button', { name: 'The Lantern', exact: true }).click()
  await page.locator('.side-pick').getByRole('button', { name: /^Ebook/ }).first().click()
  const second = page.frameLocator('iframe[title="Second book"]')
  await expect(second.locator('.reader-title')).toHaveText('The Lantern')
  await expect(second.locator('.reader-status')).toContainText('Chapter')
  await expect(first.locator('.reader-status')).toContainText('Part')
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/side.png` : test.info().outputPath('side.png') })
  await page.getByRole('button', { name: 'Swap sides' }).click()
  await expect(first.locator('.reader-title')).toHaveText('The Lantern')
  await first.getByRole('link', { name: 'Back to book' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'The Lantern' })).toBeVisible()
})

test.describe('stories and series', () => {
  // The service worker would answer in place of the series given below.
  test.use({ serviceWorkers: 'block' })
  test('ticks off the stories in a book, and shows the series in a series', async ({ page }) => {
    await signIn(page, 'reader')
    await openBook(page, 'The Keeper')
    await page.getByRole('button', { name: 'List the stories inside' }).click()
    await page.getByRole('button', { name: 'Start from the table of contents' }).click()
    const words = page.getByLabel(/One story on each line/)
    await expect(words).not.toHaveValue('')
    await words.fill('Fog Signal / Mira Vale\nThe Bell')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('checkbox', { name: /Fog Signal/ }).check()
    await expect(page.getByText('1 of 2 read')).toBeVisible()
    await page.getByText('1 of 2 read').scrollIntoViewIfNeeded()
    await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/stories.png` : test.info().outputPath('stories.png') })
    // Left as it was for the tests after this one.
    await page.getByRole('button', { name: 'Change the list' }).click()
    await words.fill('')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('button', { name: 'List the stories inside' })).toBeVisible()

    const inside = (id: string, name: string, place: string) => ({ id, name, place, books: 3, covers: [] })
    await page.route('**/api/v2/series/coast', (r) => r.fulfill({ json: { id: 'coast', name: 'The Coast', works: [], progress: { read: 0, total: 0, next: null, gaps: [] }, parent: { id: 'sea', name: 'The Sea', place: '2' }, within: [inside('a', 'Tides', '1'), inside('b', 'Winds', '2')] } }))
    await page.goto('/#/series/coast')
    await expect(page.getByRole('heading', { name: 'Series in this one' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'The Sea' })).toBeVisible()
    await page.getByText('Part of a bigger series').click()
    await expect(page.getByLabel('The bigger series')).toHaveValue('The Sea')
    await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/series-inside.png` : test.info().outputPath('series-inside.png') })
  })
})

test('reads a book whose lines run down the page, and turns them across', async ({ page }) => {
  await signIn(page, 'quill')
  await openBook(page, 'Umi no Asa')
  await read(page)
  const status = page.locator('.reader-status')
  await expect(status).toContainText('%')
  // What of the made-up book is on the page now: the first and last lines, and how they are set.
  const shown = () =>
    page.evaluate(() => {
      const view = document.querySelector('.foliate') as unknown as { lastLocation: { range: Range }; renderer: { getContents(): { doc: Document }[] } }
      const doc = view.renderer.getContents()[0].doc
      const text = view.lastLocation.range.toString()
      const seen = [...text.matchAll(/(\d+)。/g)].map((m) => Number(m[1]))
      const reading = doc.querySelector('rt')!
      return { mode: getComputedStyle(doc.body).writingMode, seen, readings: getComputedStyle(reading).display !== 'none' }
    })
  await expect.poll(async () => (await shown()).mode).toBe('vertical-rl')
  const first = await shown()
  expect(first.readings).toBe(true)
  expect(first.seen[0]).toBe(1)
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/vertical.png` })
  // The next page of lines that run down is to the left, and starts where this one ended.
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => (await shown()).seen[0] ?? 0).toBeGreaterThanOrEqual(first.seen.at(-1)!)
  const second = await shown()
  expect(second.seen[0]).toBeLessThanOrEqual(first.seen.at(-1)! + 1)

  await page.getByRole('button', { name: 'Reading settings' }).click()
  await page.getByText('Show the small readings above Japanese and Chinese words').click()
  await expect.poll(async () => (await shown()).readings).toBe(false)
  await page.getByLabel('Page turns').selectOption('fade')
  // Without the readings more fits on a page, so the top of it may be another line now.
  const top = (await shown()).seen[0]
  await page.getByLabel('Lines run').selectOption('across')
  await expect.poll(async () => (await shown().catch(() => null))?.mode, { timeout: 10_000 }).toBe('horizontal-tb')
  // Opened again at the same place, not at the start.
  await expect.poll(async () => (await shown()).seen.includes(top)).toBe(true)
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/across.png` })
  await page.getByRole('button', { name: 'Reset page settings' }).click()
})

test('shows the words of a PDF as text that fits the screen', async ({ page }) => {
  await signIn(page, 'quill')
  await openBook(page, 'Slip Ledger')
  await read(page)
  await page.setViewportSize({ width: 390, height: 780 })
  const status = page.locator('.reader-status')
  await expect(status).toContainText('Page 1 of 3')
  await page.getByRole('button', { name: 'As text' }).click()
  const text = page.getByRole('region', { name: /^Page \d$/ })
  await expect(text).toContainText('Tally 28 on sheet 1 of the slip ledger, kept in pencil.')
  const size = () => text.locator('p').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
  const before = await size()
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect.poll(size).toBeGreaterThan(before)
  // It never needs sideways scrolling, and long pages scroll down.
  expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight)).toBe(true)
  await page.keyboard.press('ArrowRight')
  await expect(text).toContainText('Tally 1 on sheet 2')
  await expect(status).toContainText('Page 2 of 3')
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/pdf-text.png` })
  await page.getByRole('button', { name: 'As text' }).click()
  await expect(text).toHaveCount(0)
  await expect(page.locator('.textLayer')).toContainText('sheet 2')
})

test('opens a picture book with fixed pages, two at a time, and has it read itself aloud', async ({ page, browserName }) => {
  const broken: string[] = []
  page.on('pageerror', (e) => broken.push(e.message))
  await signIn(page, 'quill')
  await openBook(page, 'Four Seabirds')
  await read(page)
  const status = page.locator('.reader-status')
  await expect(status).toContainText('%')
  /** The words on the pages in view, and which of them are marked as being read. */
  const seen = () =>
    page.evaluate(() => {
      const view = document.querySelector('.foliate') as unknown as { renderer: { getContents(): { doc: Document }[] } }
      const docs = view.renderer.getContents().map((c) => c.doc).filter((d) => d?.body?.textContent?.trim())
      return { words: docs.map((d) => d.body.textContent!.trim()), read: docs.flatMap((d) => [...d.querySelectorAll('.bnx-spoken')].map((e) => e.textContent)) }
    })
  await expect.poll(async () => (await seen()).words).toEqual(['One gull sat on the roof.'])
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await seen()).words).toEqual(['Two gulls sat on the boat.', 'Three gulls sat on the wall.'])
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => (await seen()).words).toEqual(['One gull sat on the roof.'])

  // WebKit on Windows has no sound from inside a book; there the last page is turned to by hand.
  const plays = !(browserName === 'webkit' && process.platform === 'win32')
  if (plays) {
    await page.getByRole('button', { name: 'Read to me' }).click()
    const bar = page.getByRole('region', { name: 'Narration' })
    await expect.poll(async () => (await seen()).read, { timeout: 10_000 }).toEqual(['One gull sat on the roof.'])
    // It turns the pages itself, and reads the left one of two before the right one.
    await expect.poll(async () => (await seen()).read, { timeout: 10_000 }).toEqual(['Two gulls sat on the boat.'])
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/picture-book.png` })
    await expect.poll(async () => (await seen()).read, { timeout: 10_000 }).toEqual(['Three gulls sat on the wall.'])
    await bar.getByRole('button', { name: 'Pause' }).click()
    await page.waitForTimeout(2500)
    expect((await seen()).read).toEqual(['Three gulls sat on the wall.'])
    await bar.getByRole('button', { name: 'Play' }).click()
    await expect.poll(async () => (await seen()).read, { timeout: 10_000 }).toEqual(['Then they all flew home.'])
    // At the end it stops, ready to start again.
    await expect(bar.getByRole('button', { name: 'Play' })).toBeVisible({ timeout: 10_000 })
    await expect(status).toContainText('100%')
    await bar.getByRole('button', { name: 'Stop' }).click()
    await expect(bar).toHaveCount(0)
  } else {
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => (await seen()).words.length).toBe(2)
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => (await seen()).words).toEqual(['Then they all flew home.'])
    await page.waitForTimeout(1500)
  }

  // Held upright, a phone shows one page at a time.
  await page.setViewportSize({ width: 390, height: 780 })
  await page.reload()
  await expect.poll(async () => (await seen().catch(() => ({ words: [] }))).words, { timeout: 10_000 }).toEqual(['Then they all flew home.'])
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => (await seen()).words).toEqual(['Three gulls sat on the wall.'])
  expect(broken).toEqual([])
})
