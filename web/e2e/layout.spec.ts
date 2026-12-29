import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

const PAGES = ['', 'library', 'stats', 'community', 'achievements', 'challenges', 'preferences', 'admin', 'account', 'notifications', 'podcasts', 'physical', 'trackers', 'appearance', 'player']
// Even something hidden must not make the frame itself scroll, or focusing it would push the top bar away.
const down = (page: Page) => page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight)
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

for (const [name, viewport] of [
  ['a desktop', { width: 1280, height: 800 }],
  ['a tablet', { width: 820, height: 1180 }],
  ['a phone', { width: 390, height: 844 }]
] as const) {
  test(`no page is wider than the screen on ${name}, and the menu stays in view`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await signIn(page)
    for (const p of PAGES) {
      await page.goto(`/#/${p}`)
      await expect(page.locator('main h1').first()).toBeVisible()
      expect(await sideways(page), `#/${p}`).toBe(0)
      expect(await down(page), `#/${p}`).toBe(0)
      // The page scrolls inside itself, so the menu (and the player, when playing) never leave the screen.
      await expect(page.getByRole('navigation', { name: 'Main' })).toBeInViewport()
    }
  })
}

test('a new page starts at the top, and Back returns to the place', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 })
  await signIn(page)
  await page.goto('/#/library')
  const main = page.locator('main')
  await expect(page.locator('.card-title').first()).toBeVisible()
  // Far enough down that the last book is on screen.
  await page.locator('.card-title').last().scrollIntoViewIfNeeded()
  const place = await main.evaluate((el) => el.scrollTop)
  expect(place).toBeGreaterThan(100)
  await page.locator('.card-title').last().click()
  await expect(page).toHaveURL(/#\/work\//)
  await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(0)
  await page.goBack()
  await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(place)
})

test('an address that leads nowhere says so', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/nowhere-at-all')
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
  await page.getByRole('link', { name: 'Go to Home' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
})

test('a session ended elsewhere returns to the sign-in screen', async ({ page }) => {
  await signIn(page)
  const token = await page.evaluate(() => localStorage.getItem('biblionox.token'))
  // Signed out from another device.
  expect((await page.request.post('/api/v2/logout', { headers: { Authorization: `Bearer ${token}` } })).status()).toBe(204)
  // The next thing the app asks for (a cover still loading, or the next page) is refused, and the
  // sign-in screen comes back. Moving on by address, since the menu may already be gone.
  await page.evaluate(() => (window.location.hash = '#/library'))
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})

test('the search box in the top bar is there on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page)
  const box = page.locator('#appbar-search')
  await expect(box).toBeVisible()
  await box.fill('echo')
  await box.press('Enter')
  await expect(page).toHaveURL(/#\/search\/echo/)
})

test('the menu shrinks to icons, hides, and stays that way', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page)
  const menu = page.getByRole('navigation', { name: 'Main' })
  const width = async () => (await menu.boundingBox())?.width ?? 0
  const full = await width()
  await page.getByRole('button', { name: 'Show icons only' }).click()
  expect(await width()).toBeLessThan(full / 2)
  // An icon still says where it leads.
  await expect(menu.getByRole('link', { name: 'Series' })).toHaveAttribute('title', 'Series')
  await page.keyboard.press('Control+Shift+Backslash')
  await expect(menu).toBeHidden()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await expect(menu).toBeHidden()
  await page.getByRole('button', { name: 'Show the menu' }).click()
  await page.getByRole('button', { name: 'Show the menu labels' }).click()
  expect(await width()).toBe(full)
  // On a phone the full menu opens whatever was chosen on a wide screen.
  await page.keyboard.press('Control+Shift+Backslash')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(menu).toBeInViewport()
})

test('up to 900 pixels wide the menu is a drawer, and wider it stays beside the page', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 1100 })
  await signIn(page)
  const menu = page.getByRole('navigation', { name: 'Main' })
  const series = menu.getByRole('link', { name: 'Series' })
  const page0 = async () => (await page.locator('main').boundingBox())!.x
  await expect(series).toBeHidden()
  expect(await page0()).toBe(0)
  await menu.getByRole('button', { name: 'Menu' }).click()
  await expect(series).toBeInViewport()
  // A tap beside it shuts it, and so does picking a page.
  await page.mouse.click(800, 500)
  await expect(series).toBeHidden()
  await menu.getByRole('button', { name: 'Menu' }).click()
  await series.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Series' })).toBeVisible()
  await expect(series).toBeHidden()

  await page.setViewportSize({ width: 901, height: 1100 })
  await expect(series).toBeInViewport()
  expect(await page0()).toBeGreaterThan(200)

  // Folded sections can still be opened in the drawer when a wide screen shows icons only.
  await page.getByRole('button', { name: 'Show icons only' }).click()
  await page.setViewportSize({ width: 900, height: 1100 })
  await menu.getByRole('button', { name: 'Menu' }).click()
  await menu.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(menu.getByRole('link', { name: 'Appearance' })).toBeVisible()
})

test('a question box can be cancelled from the keyboard', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/admin')
  const remove = page.locator('.admin-list').first().getByRole('button', { name: 'Remove', exact: true })
  await remove.focus()
  await page.keyboard.press('Enter')
  const box = page.getByRole('dialog')
  await expect(box.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  await expect(remove).toBeFocused()
})

test('on a phone the reader keeps its tools on one row, and all of them can be reached', async ({ page }) => {
  // The place isn't kept: the reading tests start this book from the beginning.
  await page.route('**/api/v2/progress', (route) => route.fulfill({ json: { saved: false } }))
  await signIn(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/library?q=Lantern')
  await page.locator('.card-title', { hasText: 'The Lantern' }).click()
  await page.getByRole('link', { name: /^(Read|Resume)/ }).first().click()
  await expect(page.locator('.reader-status')).toContainText('Chapter')
  expect((await page.locator('.reader-tools').boundingBox())!.height).toBeLessThan(60)
  await page.getByRole('button', { name: 'Reading settings' }).click()
  await expect(page.getByRole('heading', { name: 'Reading settings' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reading settings' })).toBeInViewport()
})
