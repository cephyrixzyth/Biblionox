import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}
test.beforeEach(async ({ page }) => signIn(page))

test('another catalogue is added, browsed and searched, and a book comes from it', async ({ page, baseURL }) => {
  // This server's own catalogue stands in for somebody else's.
  await page.goto('/#/catalogues')
  await expect(page.getByRole('heading', { level: 1, name: 'Catalogues' })).toBeVisible()
  await page.getByLabel('OPDS address').fill(`${baseURL}/opds/v1.2`)
  await page.getByLabel('Name (or leave empty)').fill('The other shelf')
  await page.getByLabel('Username, if it needs one').fill('reader')
  await page.getByLabel('Password').fill('not it')
  await page.locator('form').getByRole('button', { name: 'Add a catalogue' }).click()
  await expect(page.getByText(/name and password, or refused/)).toBeVisible()
  await page.getByLabel('Password').fill('turn the page')
  await page.locator('form').getByRole('button', { name: 'Add a catalogue' }).click()

  const shelf = page.locator('section', { has: page.getByRole('heading', { level: 2, name: 'The other shelf' }) })
  await expect(shelf).toBeVisible()
  await shelf.getByRole('button', { name: 'All books' }).click()
  const books = page.locator('.catalogue-book')
  await expect(books.first()).toBeVisible()
  await page.getByRole('navigation', { name: 'Back to' }).getByRole('button', { name: 'The other shelf' }).click()
  await page.getByLabel('Search The other shelf').fill('harbor')
  await page.getByRole('search').getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByRole('heading', { level: 2, name: /Found for/ })).toBeVisible()
  const entry = books.first()
  await expect(entry.getByRole('link', { name: 'In your library' })).toBeVisible()
  await entry.getByRole('button', { name: /^Add (EPUB|PDF|MP3|M4B|CBZ)/ }).first().click()
  await expect(entry.getByText('Added to your library.')).toBeVisible({ timeout: 20_000 })

  await page.getByRole('button', { name: 'Remove' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByText('There are no catalogues yet.', { exact: false })).toBeVisible()
})

test('a folder on another computer is looked at before it is added', async ({ page, baseURL }) => {
  await page.goto('/#/admin')
  const box = page.getByRole('region', { name: 'Books on another computer' })
  await box.getByLabel('Address of the folder').fill(`${baseURL}/nothing-here`)
  await box.getByLabel('Folder for the copies (or leave empty)').fill('/tmp/biblionox-e2e-copies')
  await box.getByRole('button', { name: 'Add and start copying' }).click()
  await expect(box.getByRole('alert')).toContainText('There is no')
  await box.getByLabel('How it is reached').selectOption('sftp')
  await expect(box.getByLabel('Private key, in place of a password')).toBeVisible()
})

test('a book is turned into another format and kept beside the first', async ({ page }) => {
  await page.goto('/#/library')
  await page.getByRole('link', { name: /The Keeper/ }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'The Keeper' })).toBeVisible()
  await page.getByText('Convert the EPUB').click()
  const box = page.locator('.convert-book').first()
  await box.getByLabel('Format').selectOption('mobi')
  const saved = page.waitForEvent('download')
  await box.getByRole('button', { name: 'Download a copy' }).click()
  expect((await saved).suggestedFilename()).toMatch(/\.mobi$/)
  await box.getByRole('button', { name: 'Add it to the library' }).click()
  await expect(page.getByText('Convert the MOBI')).toBeVisible({ timeout: 20_000 })
})
