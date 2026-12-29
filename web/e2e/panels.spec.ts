import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}
async function openBook(page: Page, title: string) {
  await page.goto('/#/library')
  await page.getByRole('link', { name: new RegExp(title) }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}
const panelIds = (page: Page) => page.locator('[data-panel]').evaluateAll((els) => els.filter((el) => (el as HTMLElement).offsetHeight).map((el) => (el as HTMLElement).dataset.panel))
const tools = (page: Page, panel: string) => page.locator(`[data-panel="${panel}"] .panel-tools`)
async function audit(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([])
}

test('a book’s page can be arranged by button and by dragging, and stays that way', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 3400 })
  await signIn(page)
  await openBook(page, 'The Keeper')
  await page.getByRole('button', { name: 'Arrange page' }).click()
  await expect(page.getByRole('heading', { name: 'Arrange', exact: true })).toBeFocused()
  await expect(page.locator('[data-panel="journal"] h2')).toBeVisible()
  await audit(page)

  // By button: the focus stays on it, so it can be pressed again.
  const before = await panelIds(page)
  const up = tools(page, 'journal').getByRole('button', { name: /up$/ })
  await up.click()
  const moved = await panelIds(page)
  expect(moved.indexOf('journal')).toBe(before.indexOf('journal') - 1)
  await tools(page, 'copies').getByRole('button', { name: /a third wide/ }).click()
  const board = (await page.locator('.board').boundingBox())!
  expect((await page.locator('[data-panel="copies"]').boundingBox())!.width).toBeLessThan(board.width / 2)
  await expect(tools(page, 'copies').getByRole('button', { name: /half wide/ })).toBeFocused()

  // By dragging the handle to the top of the first panel.
  const grip = (await page.locator('[data-panel="journal"] .panel-grip').boundingBox())!
  const ids = await panelIds(page)
  const first = ids[0] === 'journal' ? ids.at(-1)! : ids[0]!
  const target = page.locator(`[data-panel="${first}"]`)
  const box = (await target.boundingBox())!
  await page.mouse.move(grip.x + 10, grip.y + 10)
  await page.mouse.down()
  await page.mouse.move(box.x + 12, box.y + 14, { steps: 8 })
  await expect(target).toHaveClass(/drop-before/)
  await page.mouse.up()
  const dragged = await panelIds(page)
  expect(dragged.indexOf('journal')).toBe(dragged.indexOf(first) - 1)

  await tools(page, 'journal').getByRole('button', { name: /^Fold / }).click()
  await tools(page, 'copies').getByRole('button', { name: /^Hide / }).click()
  await expect(page.locator('[data-panel="copies"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('[data-panel="copies"]')).toBeVisible()
  // The account has it: a browser that forgot everything but the sign-in still shows it.
  await page.waitForResponse((r) => r.url().endsWith('/me/preferences') && r.request().method() === 'PUT')
  await page.evaluate(() => localStorage.removeItem('biblionox.layouts'))
  await page.reload()
  await expect(page.locator('[data-panel="journal"] .panel-fold')).toHaveAttribute('aria-expanded', 'false')
  expect((await panelIds(page)).indexOf('journal')).toBe(0)

  await page.getByRole('button', { name: 'Arrange page' }).click()
  // Listened for beforehand: the save can be over before the page is seen to have changed.
  const saved = page.waitForResponse((r) => r.url().endsWith('/me/preferences') && r.request().method() === 'PUT')
  await page.getByRole('button', { name: 'Back to the default' }).click()
  await expect.poll(() => panelIds(page)).toEqual(before)
  await saved
})

test('layouts are saved by name, exported, imported and refused when damaged', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'The Keeper')
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search books, pages and actions' }).fill('Just the book')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-panel="details"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Arrange page' }).click()
  const choice = page.getByRole('combobox', { name: 'Layout' })
  await expect(choice.locator('option:checked')).toHaveText('Just the book')
  await page.getByRole('checkbox', { name: 'About the book' }).uncheck()
  await page.getByLabel('New name').fill('Quiet')
  await page.getByRole('button', { name: 'Save as a layout' }).click()
  await expect(choice.locator('option:checked')).toHaveText('Quiet')

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export' }).click()
  const text = readFileSync((await (await download).path())!, 'utf8')
  await page.getByRole('button', { name: 'Delete', exact: true }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(choice.locator('option', { hasText: 'Quiet' })).toHaveCount(0)

  const file = page.locator('.arrange input[type=file]')
  await file.setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(text.slice(0, 60)) })
  await expect(page.getByRole('alert')).toContainText('damaged')
  await file.setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  await expect(choice.locator('option:checked')).toHaveText('Quiet')
  await expect(page.getByRole('checkbox', { name: 'About the book' })).not.toBeChecked()
  await page.getByRole('button', { name: 'Back to the default' }).click()
  await page.waitForResponse((r) => r.url().endsWith('/me/preferences') && r.request().method() === 'PUT')
})

test('a panel in its own window is live, wears the theme and comes back', async ({ page }) => {
  await signIn(page)
  await openBook(page, 'The Keeper')
  await page.getByRole('button', { name: 'Arrange page' }).click()
  const opened = page.waitForEvent('popup')
  await tools(page, 'copies').getByRole('button', { name: /in its own window$/ }).click()
  const win = await opened
  await expect(win.getByRole('heading', { name: 'Ebook' })).toBeVisible()
  await expect(page.locator('[data-panel="copies"] h2')).toHaveCount(0)
  await page.getByRole('button', { name: /^Theme: / }).click()
  await page.locator('.theme-list label:has(input[value="parchment"])').click()
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'parchment')
  await expect(win.locator('body')).toHaveCSS('background-color', 'rgb(239, 229, 210)')
  await win.close()
  await expect(page.locator('[data-panel="copies"] h2').first()).toBeVisible()
})

test('the full player shows chapters and lists as panels', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/player')
  await expect(page.getByText('Nothing is playing.')).toBeVisible()
  await openBook(page, 'The Keeper')
  await page.getByRole('button', { name: /^(Listen|Resume at \d+%)$/ }).first().click()
  await page.getByRole('link', { name: 'Full player' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'The Keeper' })).toBeVisible()
  // One set of controls, not the bar's as well.
  await expect(page.getByRole('button', { name: /^(Play|Pause)$/ })).toHaveCount(1)
  await expect(page.getByRole('region', { name: 'Bookmarks' })).toBeVisible()
  await audit(page)
  await page.goto('/#/library')
  await expect(page.getByRole('link', { name: 'Full player' })).toBeVisible()
})

test.describe('without the offline copy', () => {
  // In WebKit it would answer in place of the series given below.
  test.use({ serviceWorkers: 'block' })

  test('the full player brings a fading sound back when touched, and offers the next book', async ({ page, request }) => {
    test.setTimeout(60_000)
    const { token } = await (await request.post('/api/v2/login', { data: { username: 'reader', password: 'turn the page' } })).json()
    const headers = { authorization: `Bearer ${token}` }
    const { works } = await (await request.get('/api/v2/works?q=Echo%20Two', { headers })).json()
    const work = await (await request.get(`/api/v2/works/${works[0].id}`, { headers })).json()
    const holdingId = work.editions.flatMap((e: { holdings: { id: string }[] }) => e.holdings)[0].id
    await page.route('**/api/v2/listening/next-in-series/*', (route) => route.fulfill({ json: { next: { workId: work.id, holdingId, seriesName: 'Echoes', position: '2', work: works[0] } } }))

    await signIn(page)
    await openBook(page, 'Echo One')
    await page.getByRole('button', { name: /^(Listen|Resume at \d+%)$/ }).first().click()
    await page.getByRole('link', { name: 'Full player' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Echo One' })).toBeVisible()
    const volume = () => page.locator('audio[src]').evaluateAll((all) => Math.min(...all.filter((a) => !(a as HTMLAudioElement).paused).map((a) => (a as HTMLAudioElement).volume)))
    await page.getByRole('region', { name: 'Sleep timer' }).getByRole('button', { name: 'At the end of this chapter' }).click()
    await expect.poll(volume, { timeout: 20_000 }).toBeLessThan(0.9)
    await page.getByRole('heading', { level: 1, name: 'Echo One' }).click()
    await expect.poll(volume).toBe(1)
    // Further from the chapter's end, where the timer would stop it.
    await page.getByRole('button', { name: /^Back \d+ seconds$/ }).click()
    await page.getByRole('region', { name: 'Sleep timer' }).getByRole('button', { name: 'Turn off the sleep timer' }).click()

    await page.getByRole('button', { name: 'Forward 30 seconds' }).click()
    const offer = page.getByRole('region', { name: /Echoes/ })
    await expect(offer).toContainText('Echo Two', { timeout: 15_000 })
    await offer.getByRole('button', { name: 'Play now' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Echo Two' })).toBeVisible()
    await expect(offer).toHaveCount(0)
  })
})

test('text size, spacing, labels and an accent of your own', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/appearance')
  await expect(page.getByRole('heading', { level: 1, name: 'Look and spacing' })).toBeVisible()
  const height = () => page.locator('.look-page h2').first().evaluate((el) => el.getBoundingClientRect().height)
  const normal = await height()
  await page.getByRole('radio', { name: 'Larger' }).check()
  expect(await height()).toBeGreaterThan(normal * 1.15)
  // Nothing falls off the side, and the menu's last entry can still be reached.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  expect(await page.locator('.shell').evaluate((el) => Math.round(el.getBoundingClientRect().height) - innerHeight)).toBeLessThanOrEqual(1)
  // Nearly black can't be read on a dark page.
  await page.locator('.look-page label', { hasText: 'Night study' }).click()
  await page.locator('input[type=color]').fill('#222222')
  await expect(page.getByText(/hard to read in/)).toBeVisible()
  await page.getByRole('radio', { name: 'Hidden' }).first().check()
  await audit(page)
  await page.goto('/#/library')
  await expect(page.getByRole('link', { name: /The Keeper/ }).first()).toBeVisible()
  expect((await page.locator('.card-title').first().boundingBox())!.width).toBeLessThanOrEqual(2)
  await page.goto('/#/appearance')
  await page.getByRole('button', { name: 'Back to the usual look' }).click()
  expect(Math.abs((await height()) - normal)).toBeLessThan(1)
})

test('hidden labels leave names where there is nothing else to go by, and spacing leaves the cover size alone', async ({ page }) => {
  await signIn(page)
  const set = (values: object) => page.evaluate((v) => localStorage.setItem('biblionox.appearance', JSON.stringify({ ...JSON.parse(localStorage.getItem('biblionox.appearance') ?? '{}'), ...v })), values)
  const name = (within: string) => page.locator(`${within} .card-title`).first().evaluate((el) => ({ longest: Math.max((el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight), opacity: getComputedStyle(el).opacity }))
  const cards = () => page.locator('.grid > .card').first().evaluate((el) => (el as HTMLElement).offsetWidth)
  const view = (v: string) => page.getByRole('button', { name: v, exact: true }).click()

  for (const labels of ['hidden', 'hover']) {
    await set({ labels })
    await page.goto('/#/library')
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-labels', labels)
    await view('Covers')
    await page.mouse.move(0, 0)
    if (labels === 'hidden') expect((await name('.grid')).longest).toBeLessThanOrEqual(2)
    else await expect.poll(async () => (await name('.grid')).opacity).toBe('0')
    for (const [v, within] of [['Spines', '.spine-row'], ['List', '.work-row']]) {
      await view(v!)
      await page.mouse.move(0, 0)
      await expect.poll(async () => (await name(within!)).opacity, `${v}, ${labels}`).toBe('1')
      expect((await name(within!)).longest, `${v}, ${labels}`).toBeGreaterThan(30)
    }
    // The library look's shelves are spines too.
    await page.goto('/#/')
    await page.evaluate(() => (document.documentElement.dataset.look = 'library'))
    await expect.poll(async () => (await name('.home-row .shelf')).opacity).toBe('1')
    expect((await name('.home-row .shelf')).longest, `library look, ${labels}`).toBeGreaterThan(30)
  }

  await set({ labels: 'shown' })
  for (const [width, density] of [[1300, 'compact'], [1300, 'roomy'], [1300, 'normal'], [400, 'normal'], [400, 'compact']] as const) {
    await page.setViewportSize({ width, height: 800 })
    await set({ density })
    await page.goto('/#/library')
    await page.reload()
    await view('Covers')
    const sizes: number[] = []
    for (const size of ['Small', 'Medium', 'Large']) {
      await page.getByRole('button', { name: new RegExp(size, 'i') }).first().click()
      sizes.push(await cards())
    }
    expect(sizes[0], `${width} ${density}: ${sizes}`).toBeLessThan(sizes[1]!)
    expect(sizes[2], `${width} ${density}: ${sizes}`).toBeGreaterThan(sizes[1]!)
  }
})

test.describe('a page coloured from the cover', () => {
  // The service worker would fetch the cover itself, past the picture given here.
  test.use({ serviceWorkers: 'block' })
  test('takes its accent from the cover when asked to, and not in e-ink mode', async ({ page }) => {
    await signIn(page)
    const red = await page.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: 20, height: 30 })
      const x = c.getContext('2d')!
      x.fillStyle = '#ff5050'
      x.fillRect(0, 0, 20, 30)
      return c.toDataURL('image/png').split(',')[1]
    })
    await page.route(/\/cover/, (r) => r.fulfill({ contentType: 'image/png', body: Buffer.from(red, 'base64') }))
    const accent = () => page.locator('article.book').evaluate((el) => (el as HTMLElement).style.getPropertyValue('--accent'))
    await openBook(page, 'The Keeper')
    expect(await accent()).toBe('')
    const book = page.url()
    await page.goto('/#/appearance')
    await page.locator('.look-page label', { hasText: 'Night study' }).click()
    await page.getByRole('radio', { name: "From the book's cover" }).check()
    await page.goto(book)
    await expect.poll(accent).toBe('#ff5050')
    await expect(page.locator('article.book .primary').first()).toHaveCSS('background-color', 'rgb(255, 80, 80)')
    await audit(page)
    await page.goto('/#/preferences')
    await page.getByRole('checkbox', { name: 'E-ink mode' }).check()
    await page.goto(book)
    await expect(page.locator('article.book')).toBeVisible()
    expect(await accent()).toBe('')
  })
})
