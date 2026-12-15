import { expect, test } from '@playwright/test'

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

test('an admin uploads a cover for a book, then goes back to automatic', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.goto('/#/library')
  await page.locator('.card-title', { hasText: 'Harbor Notes' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Harbor Notes' })).toBeVisible()
  // A PDF has no cover of its own, so the stand-in shows.
  await expect(page.locator('.book-cover .cover')).toHaveClass(/cover-none/)
  await page.getByRole('button', { name: 'Change cover' }).click()
  await page.getByLabel('Upload a picture').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.getByRole('status').filter({ hasText: 'Cover changed.' })).toBeVisible()
  await expect(page.locator('.book-cover .cover')).toHaveClass(/cover-shown/)
  await page.getByRole('button', { name: 'Use the cover found in the book’s files' }).click()
  await expect(page.locator('.book-cover .cover')).toHaveClass(/cover-none/)
})
