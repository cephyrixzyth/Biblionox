import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => signIn(page))

test('a followed show plays a downloaded episode and remembers it was played', async ({ page }) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Podcasts', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Podcasts' })).toBeVisible()
  await expect(page.getByText('2 unplayed')).toBeVisible()
  await page.locator('.card-title', { hasText: 'Harbor Hours' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Harbor Hours' })).toBeVisible()
  // Show notes are shown as text, not markup.
  await expect(page.getByText('A show about harbors.')).toBeVisible()
  await expect(page.getByText('Notes for the first one.')).toBeVisible()

  await page.getByRole('button', { name: 'Play First light' }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await expect(player.getByText('First light')).toBeVisible()
  await expect(player.getByText('Harbor Hours')).toBeVisible()

  const first = page.locator('.episode', { hasText: 'First light' })
  await first.getByRole('button', { name: 'Mark played' }).click()
  await expect(first.getByRole('button', { name: 'Mark unplayed' })).toBeVisible()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Podcasts', exact: true }).click()
  await expect(page.getByText('1 unplayed')).toBeVisible()
  // Played again from the start.
  await page.locator('.card-title', { hasText: 'Harbor Hours' }).click()
  await page.locator('.episode', { hasText: 'First light' }).getByRole('button', { name: 'Mark unplayed' }).click()
  await expect(page.locator('.episode', { hasText: 'First light' }).getByRole('button', { name: 'Mark played' })).toBeVisible()
})

test('an episode shows its chapters and transcript, and plays from either', async ({ page }) => {
  await page.goto('/#/podcasts')
  await page.locator('.card-title', { hasText: 'Beacon Talk' }).click()
  await page.getByRole('button', { name: 'Play Keeping watch' }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  const chapter = player.getByRole('combobox', { name: 'Chapter' })
  await expect(chapter.locator('option')).toHaveText(['Opening', 'The lighthouse'])
  await player.getByRole('button', { name: 'Pause' }).click()
  await chapter.selectOption({ label: 'The lighthouse' })
  await expect(player.getByRole('slider', { name: 'Position' })).toHaveValue('3')
  await expect(player.locator('.mp-title')).toContainText('The lighthouse')

  await player.getByRole('button', { name: 'Transcript' }).click()
  const lines = player.locator('.transcript li')
  await expect(lines).toHaveCount(2)
  await expect(lines.nth(1)).toHaveAttribute('aria-current', 'true')
  await expect(lines.first()).toContainText('Sam: Good morning, harbor.')
  await lines.first().getByRole('button', { name: 'Play from 0:00' }).click()
  await expect(lines.first()).toHaveAttribute('aria-current', 'true')
})

test('each person can take podcasts out of their menu and put them back', async ({ page }) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Podcasts', exact: true }).click()
  await page.getByLabel('Show podcasts in my menu').uncheck()
  await page.getByRole('link', { name: 'Home' }).click()
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Podcasts', exact: true })).toHaveCount(0)
  await page.goto('/#/podcasts')
  await page.getByLabel('Show podcasts in my menu').check()
  await page.getByRole('link', { name: 'Home' }).click()
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Podcasts', exact: true })).toBeVisible()
})

test('a show goes in a folder, is listed from the start, and is marked played', async ({ page }) => {
  await page.goto('/#/podcasts')
  await page.locator('.card-title', { hasText: 'Beacon Talk' }).click()
  await page.getByText('How you keep this show').click()
  await page.getByLabel('Folder').fill('Sea')
  await page.getByLabel('List the oldest episode first').check()
  await page.locator('form', { has: page.getByLabel('Folder') }).getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  const titles = page.locator('.episode strong')
  // The list is put in its new order a moment after the save.
  const order = ['Keeping watch', 'Fog report 1', 'Fog report 2', 'Fog report 3']
  await expect(titles).toHaveText(order)

  await titles.first().waitFor()
  await page.locator('.episode').nth(1).getByRole('button', { name: 'Mark this and older as played' }).click()
  await expect(page.getByText('Marked 2 episodes as played.')).toBeVisible()
  await page.getByRole('combobox', { name: 'Show' }).selectOption({ label: 'Not played yet' })
  await expect(titles).toHaveText(order.slice(2))

  await page.goto('/#/podcasts')
  await expect(page.getByRole('region', { name: 'Sea' }).locator('.card-title')).toHaveText(['Beacon Talk'])

  // Put back, so the other tests find the shows as they expect them.
  await page.locator('.card-title', { hasText: 'Beacon Talk' }).click()
  for (const title of order.slice(0, 2)) await page.locator('.episode', { hasText: title }).getByRole('button', { name: 'Mark unplayed' }).click()
  await page.getByText('How you keep this show').click()
  await page.getByLabel('Folder').fill('')
  await page.getByLabel('List the oldest episode first').uncheck()
  await page.locator('form', { has: page.getByLabel('Folder') }).getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
})
