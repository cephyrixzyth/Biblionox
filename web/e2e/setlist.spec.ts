import { expect, test, type Page } from '@playwright/test'

async function shelve(page: Page, title: string, first: boolean) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill(title)
  await page.locator('.card-title', { hasText: title }).click()
  await page.getByText(/^Shelves \(/).click()
  if (first) {
    await page.getByLabel('New shelf name').fill('Concert')
    await page.getByRole('button', { name: 'Add to new shelf' }).click()
    await expect(page.getByLabel('Concert')).toBeChecked()
  } else {
    await page.getByLabel('Concert').click()
    await expect(page.getByLabel('Concert')).toBeChecked()
  }
}

test('a shelf is put in order, and its PDFs play one after another', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill('pip')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await shelve(page, 'Harbor Notes', true)
  await shelve(page, 'Slip Ledger', false)
  await page.getByRole('link', { name: 'Shelves', exact: true }).click()
  await page.getByRole('link', { name: 'Concert' }).click()
  await expect(page.locator('.card-title')).toHaveText(['Slip Ledger', 'Harbor Notes'])

  await page.getByRole('button', { name: 'Put in order' }).click()
  await page.getByRole('button', { name: 'Move Harbor Notes up' }).click()
  // The row went to the top, where "up" has no use: the keyboard stays on it all the same.
  await expect(page.getByRole('button', { name: 'Move Harbor Notes down' })).toBeFocused()
  await page.getByRole('button', { name: 'Save order' }).click()
  await expect(page.locator('.card-title')).toHaveText(['Harbor Notes', 'Slip Ledger'])
  await page.reload()
  await expect(page.locator('.card-title')).toHaveText(['Harbor Notes', 'Slip Ledger'])

  await page.getByRole('button', { name: 'Play as a setlist' }).click()
  const status = page.locator('.reader-status')
  await expect(status).toContainText('Piece 1 of 2 · next: Slip Ledger')
  await expect(status).toContainText('Page 1 of')
  const pages = Number(/of (\d+)/.exec((await status.textContent())!)![1])
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/setlist.png` })
  for (let i = 0; i < pages; i++) {
    await expect(status).toContainText(`Page ${i + 1} of`)
    await page.keyboard.press('ArrowRight')
  }
  await expect(page.locator('.reader-title')).toHaveText('Slip Ledger')
  await expect(status).toContainText('Piece 2 of 2, the last')
  await expect(status).toContainText('Page 1 of')
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('.reader-title')).toHaveText('Harbor Notes')
  await expect(status).toContainText(`Page ${pages} of ${pages}`)
})
