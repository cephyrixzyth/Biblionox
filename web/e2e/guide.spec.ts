import { expect, test, type Page } from '@playwright/test'

async function openLantern(page: Page, chapter: string) {
  await page.goto('/')
  await page.getByLabel('Username').fill('lexi')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('link', { name: 'Library' }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('The Lantern')
  await page.locator('.card-title', { hasText: 'The Lantern' }).click()
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toContainText('%')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: chapter }).click()
  await expect(page.locator('.reader-status')).toContainText(chapter)
}

test('the recap and guide stop at the reader’s place', async ({ page }) => {
  // At the top of chapter one there is nothing behind the reader.
  await openLantern(page, 'Chapter One')
  await page.getByRole('button', { name: 'Story so far' }).click()
  const panel = page.locator('.guide')
  await expect(panel.getByText('It never covers anything past the page you are on.')).toBeVisible()
  await expect(panel.getByText('The title and author are not sent.')).toBeVisible()
  await panel.getByRole('button', { name: 'Write the recap' }).click()
  await expect(panel.getByText('Read a little further first.')).toBeVisible()

  // At the top of chapter two, chapter one is behind the reader, and the bell that opens chapter two is not.
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter Two' }).click()
  await expect(page.locator('.reader-status')).toContainText('Chapter Two')
  await page.getByRole('button', { name: 'Story so far' }).click()
  await expect(panel.getByText('A quiet lantern story has begun.')).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText('Covers the book up to Chapter One')).toBeVisible()
  await expect(panel).not.toContainText('bell')
  await panel.getByRole('tab', { name: 'Who and what' }).click()
  await expect(panel.getByText('The lantern', { exact: true })).toBeVisible()
  await expect(panel).not.toContainText('bell')
})
