import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => signIn(page))

test('store import asks for the notice, then starts a browser sign-in', async ({ page }) => {
  // Getting books is folded away in the menu until opened.
  await page.getByRole('button', { name: 'Get books', exact: true }).click()
  await page.getByRole('link', { name: 'Store purchases' }).click()
  await expect(page.getByRole('heading', { name: 'Before you use store import' })).toBeVisible()
  const confirm = page.getByRole('button', { name: 'Turn on store import' })
  await expect(confirm).toBeDisabled()
  await page.getByLabel('I have read this and accept it').check()
  await confirm.click()
  await expect(page.getByText('No store accounts linked yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Link a store account' }).click()
  await page.getByLabel('Store', { exact: true }).selectOption({ label: 'Audible' })
  await expect(page.getByLabel('Region', { exact: true })).toBeVisible()
  await page.getByLabel('Region', { exact: true }).selectOption('uk')
  await page.getByRole('button', { name: 'Start linking' }).click()
  const open = page.getByRole('link', { name: 'Open the sign-in page' })
  await expect(open).toHaveAttribute('href', /amazon\.co\.uk\/ap\/signin/)
  await expect(page.getByLabel('Address of the page you ended on')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('No store accounts linked yet.')).toBeVisible()
})

test('a book can be noted as held at another store', async ({ page }) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('Harbor Notes')
  await page.locator('.card-title', { hasText: 'Harbor Notes' }).click()
  await page.getByLabel('Also own it at', { exact: true }).selectOption({ label: 'Kindle' })
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByText('Held in Kindle')).toBeVisible()
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByText('Held in Kindle')).toHaveCount(0)
})
