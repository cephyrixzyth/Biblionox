import { expect, test, type Page } from '@playwright/test'

/** The paragraphs of the open chapter that are shown. */
async function shown(page: Page) {
  for (const frame of page.frames().slice(1)) {
    const texts = await frame.evaluate(() => [...document.querySelectorAll('p')].filter((p) => p.getClientRects().length).map((p) => p.textContent!)).catch(() => [])
    if (texts.length) return texts
  }
  return []
}

test('paragraphs with chosen words are left out, and come back', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill('quill')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('The Lantern')
  await page.locator('.card-title', { hasText: 'The Lantern' }).click()
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toContainText('%')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter One' }).click()
  await expect.poll(async () => (await shown(page))[1]).toContain('Paragraph 2 of')
  const all = (await shown(page)).length

  await page.getByRole('button', { name: 'Reading settings' }).click()
  const box = page.getByLabel('Leave out paragraphs with these words')
  await box.fill('paragraph 2 of * story')
  await box.blur()
  await expect.poll(async () => (await shown(page)).length).toBe(all - 1)
  expect((await shown(page))[1]).toContain('Paragraph 3 of')

  // Still so when the book is opened again.
  await page.waitForTimeout(500)
  await page.reload()
  await expect.poll(async () => (await shown(page)).length, { timeout: 15_000 }).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter One' }).click()
  await expect.poll(async () => (await shown(page))[1]).toContain('Paragraph 3 of')
  await page.getByRole('button', { name: 'Reading settings' }).click()
  await box.fill('')
  await box.blur()
  await expect.poll(async () => (await shown(page))[1]).toContain('Paragraph 2 of')
})
