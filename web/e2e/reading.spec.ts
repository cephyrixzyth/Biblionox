import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

async function openBook(page: Page, title: string) {
  await page.getByRole('link', { name: 'Library' }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill(title)
  await page.locator('.card-title', { hasText: title }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

// Everything the readers and the player do must fit the app's content policy.
let refused: string[] = []
test.beforeEach(async ({ page }) => {
  refused = []
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) refused.push(m.text().slice(0, 300))
  })
  await signIn(page)
})
test.afterEach(() => expect(refused).toEqual([]))

test('library shows format chips and the shelf location', async ({ page }) => {
  await openBook(page, 'The Lantern')
  await expect(page.getByText('Study, shelf B3')).toBeVisible()
  await expect(page.locator('.chips').first()).toContainText('Ebook')
  await expect(page.locator('.chips').first()).toContainText('On the shelf')
})

test('reads an EPUB, keeps the place and offers to resume', async ({ page }) => {
  await openBook(page, 'The Lantern')
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  const status = page.locator('.reader-status')
  await expect(status).toContainText('Chapter One')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter Two' }).click()
  await expect(status).toContainText('Chapter Two')
  await page.getByRole('button', { name: 'Search in book' }).click()
  await page.locator('.reader-panel input[type=search]').fill('harbor bell')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.locator('.reader-panel li').first()).toContainText('harbor bell')
  // Progress is saved within a few seconds; leaving the reader flushes it at once.
  await page.getByRole('link', { name: 'Back to book' }).click()
  await page.reload()
  await expect(page.getByRole('link', { name: /Resume at \d+%/ })).toBeVisible()
})

test('reads a PDF page by page and searches it', async ({ page }) => {
  await openBook(page, 'Harbor Notes')
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 2')
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 2 of 2')
  await page.getByRole('searchbox', { name: 'Search in book' }).fill('harbor')
  await page.getByRole('searchbox', { name: 'Search in book' }).press('Enter')
  await page.locator('.reader-panel').getByRole('button', { name: 'Page 1 of 2' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 2')
})

test('reads a comic in two-page, right-to-left and long-strip layouts', async ({ page }) => {
  await openBook(page, 'Tides')
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 5')
  await page.getByRole('button', { name: 'Reading settings' }).click()
  await page.getByLabel('Two pages, cover alone').check()
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.spread img')).toHaveCount(2)
  await expect(page.locator('.reader-status')).toHaveText('Page 2 of 5')
  await page.getByLabel('Right to left').check()
  // In right-to-left the first image on screen is the later page.
  await expect(page.locator('.spread img').first()).toHaveAttribute('alt', 'Page 3 of 5')
  await page.getByLabel('Trim borders').check()
  await expect(page.locator('.spread img').first()).toHaveAttribute('src', /^blob:/)
  await page.getByLabel('Long strip').check()
  await expect(page.locator('.strip img')).toHaveCount(5)
})

test('reads a CBR, which the server repacks, and saves it for offline reading', async ({ page }) => {
  await openBook(page, 'Waves')
  await page.getByRole('button', { name: 'Save for offline' }).click()
  await expect(page.getByRole('button', { name: 'Remove offline copy' })).toBeVisible()
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 4')
  // Pages come in natural order: w10 is last.
  await page.getByRole('button', { name: 'Next page' }).click()
  await page.getByRole('button', { name: 'Next page' }).click()
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 4 of 4')
})

test('plays an audiobook in the mini-player across pages', async ({ page }) => {
  await openBook(page, 'Chorus')
  await page.getByRole('button', { name: 'Listen' }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await expect(player).toBeVisible()
  await expect(player.getByRole('combobox').first()).toContainText('chorus-02')
  await page.getByRole('link', { name: 'Home' }).click()
  await expect(player).toBeVisible()
  await player.getByRole('button', { name: 'Forward 30 seconds' }).click()
  await expect(player.locator('.mp-time')).toContainText('0:12 / 0:12')
})

test('command palette finds a book', async ({ page }) => {
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search books, pages and actions' }).fill('harbor')
  await page.getByRole('option', { name: /Harbor Notes/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Harbor Notes' })).toBeVisible()
})
