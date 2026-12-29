import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => signIn(page))

test('a book goes on a new manual shelf from its page, and comes off again', async ({ page }) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('Tides')
  await page.locator('.card-title', { hasText: 'Tides' }).click()
  await page.getByText('Shelves (0)').click()
  await page.getByLabel('New shelf name').fill('Weekend comics')
  await page.getByRole('button', { name: 'Add to new shelf' }).click()
  await expect(page.getByLabel('Weekend comics')).toBeChecked()
  await expect(page.getByText('Shelves (1)')).toBeVisible()

  await page.getByRole('link', { name: 'Shelves', exact: true }).click()
  await page.getByRole('link', { name: 'Weekend comics' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Weekend comics' })).toBeVisible()
  await expect(page.locator('.card-title', { hasText: 'Tides' })).toBeVisible()
  await page.getByRole('button', { name: 'Take Tides off this shelf' }).click()
  await expect(page.getByText('Nothing on this shelf yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Delete shelf' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete shelf' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Shelves' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Weekend comics' })).toHaveCount(0)
})

test('library filters save as a smart shelf that follows them', async ({ page }) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByText('Filters').click()
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption({ label: 'Audiobook' })
  await expect(page.locator('.card-title')).toHaveText(['Chorus', 'The Drift Net', 'Echo One', 'Echo Two', 'The Keeper'])
  await page.getByRole('button', { name: 'Save as smart shelf' }).click()
  await page.getByLabel('Name for the smart shelf').fill('Listening')
  await page.getByRole('button', { name: 'Create shelf' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Listening' })).toBeVisible()
  await expect(page.locator('.card-title')).toHaveText(['Chorus', 'The Drift Net', 'Echo One', 'Echo Two', 'The Keeper'])

  await page.getByRole('button', { name: 'Edit' }).click()
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption({ label: 'Comic' })
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.card-title')).toHaveText(['Gulls', 'Kites', 'Tides', 'Waves'])
  await page.getByRole('button', { name: 'Delete shelf' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete shelf' }).click()
  // Another test may have a shelf of its own at this moment.
  await expect(page.getByRole('heading', { level: 1, name: 'Shelves' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Listening' })).toHaveCount(0)
})
