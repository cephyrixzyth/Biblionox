import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => signIn(page))

const GOODREADS = [
  'Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies',
  '1,The Lantern,Ada Example,"Example, Ada",,"=""""","=""""",5,4,P,Paperback,100,2020,2020,2024/03/09,2024/01/01,"cosy",cosy (#1),read,,,,1,0',
  '2,A Book Not Here,Some Author,"Author, Some",,"=""""","=""""",0,4,P,Paperback,100,2020,2020,,2024/01/01,to-read,to-read (#1),to-read,,,,0,0'
].join('\n')

test('imports a Goodreads export and lists what is waiting for a book', async ({ page }) => {
  // Settings are folded away in the menu until opened.
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('link', { name: 'Trackers and imports' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Trackers and imports' })).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Service' })).toContainText('Hardcover')
  await page.getByLabel('Export file (CSV)').setInputFiles({ name: 'goodreads_library_export.csv', mimeType: 'text/csv', buffer: Buffer.from(GOODREADS) })
  await page.getByRole('button', { name: 'Import' }).click()
  await expect(page.getByText('Imported 2 books from Goodreads: 1 matched now, 1 waiting for the book to be added.')).toBeVisible()
  await expect(page.getByText('Shelves added: cosy')).toBeVisible()
  await page.reload()
  await expect(page.getByText('A Book Not Here')).toBeVisible()
})

test('an admin edits a book’s details from its page', async ({ page }) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('Harbor')
  await page.locator('.card-title', { hasText: 'Harbor Notes' }).click()
  await page.getByRole('button', { name: 'Book details' }).click()
  await page.getByRole('button', { name: 'Edit details' }).click()
  await page.getByLabel('Subtitle').fill('Field Notes from the Quay')
  await page.getByLabel(/^Authors \(comma between names/).fill('Bo Second, Cy Third')
  await page.getByRole('region', { name: 'Book details' }).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  await expect(page.locator('.subtitle')).toHaveText('Field Notes from the Quay')
  await expect(page.getByText('By Bo Second, Cy Third')).toBeVisible()
  await expect(page.getByText('your edit').first()).toBeVisible()
  // Changed by mistake: the latest change can be put back.
  const changes = page.getByRole('region', { name: 'Changes to the details' })
  await expect(changes.getByRole('listitem').first()).toContainText('Edited by')
  if (process.env.SHOT_DIR) await changes.scrollIntoViewIfNeeded().then(() => page.screenshot({ path: `${process.env.SHOT_DIR}/changes.png` }))
  await changes.getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('.subtitle')).toHaveCount(0)
  await expect(page.getByText('By Bo Second, Cy Third')).toHaveCount(0)
})
