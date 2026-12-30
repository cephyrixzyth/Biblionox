import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
}

test('a comic is turned into a CBZ from its page, and shows under recent work', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/library')
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('Kites')
  await page.locator('.card-title', { hasText: 'Kites' }).click()
  await page.locator('summary', { hasText: 'File tools' }).click()
  await page.getByRole('button', { name: 'Convert to CBZ' }).click()
  await expect(page.getByText(/Convert to CBZ.*kites\.cbr.*Done: kites\.cbz/)).toBeVisible({ timeout: 20_000 })
  // A CBZ has nothing left to convert.
  await expect(page.getByRole('button', { name: 'Convert to CBZ' })).toHaveCount(0)
  await page.goto('/#/file-tools')
  await expect(page.getByText(/kites\.cbr.*Done/)).toBeVisible()
})

test('the inbox rules and page size are kept', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/file-tools')
  const unpack = page.getByLabel('Unpack zip, 7z and RAR files')
  await expect(unpack).not.toBeChecked()
  await unpack.check()
  await page.getByLabel('Shrink comic pages to this height').fill('1800')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  await page.reload()
  await expect(unpack).toBeChecked()
  await expect(page.getByLabel('Shrink comic pages to this height')).toHaveValue('1800')
  // Without Noctiflux there is no choice of who does the work, only a way to connect it.
  await expect(page.getByRole('heading', { name: 'Who does the work' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Connect Noctiflux' }).click()
  await expect(page.getByRole('heading', { name: 'Noctiflux', exact: true })).toBeVisible()
})
