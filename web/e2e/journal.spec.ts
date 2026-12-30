import { expect, test, type Page } from '@playwright/test'

// These tests sign in as their own user, so the places they read to and the ratings they give
// don't change what the other specs (signed in as "reader") see.
test.beforeAll(async ({ request }) => {
  const login = await request.post('/api/v2/login', { data: { username: 'reader', password: 'turn the page' } })
  const { token } = (await login.json()) as { token: string }
  await request.post('/api/v2/admin/users', { headers: { Authorization: `Bearer ${token}` }, data: { username: 'journal', password: 'keep a journal', role: 'user' } })
})

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('journal')
  await page.getByLabel('Password').fill('keep a journal')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => signIn(page))

async function openBook(page: Page, title: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill(title)
  await page.locator('.card-title', { hasText: title }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

test('rates, favourites and reviews a book, logs a past read, and filters the library by it', async ({ page }) => {
  await openBook(page, 'Chorus')
  await page.locator('.journal-row select').selectOption({ label: 'Want to read' })
  await expect(page.locator('.journal').getByRole('status')).toHaveText('Saved')
  await page.getByRole('slider', { name: 'Your rating' }).fill('4.5')
  await page.getByRole('button', { name: 'Add to favourites' }).click()
  await expect(page.getByRole('button', { name: 'Favourite' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel('Your review or notes').fill('A warm listen.')
  await page.getByRole('button', { name: 'Save review' }).click()

  await page.getByRole('button', { name: 'Add a past read' }).click()
  await page.getByLabel('Started', { exact: true }).fill('2024-01-02')
  await page.getByLabel('Ended', { exact: true }).fill('2024-01-20')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.journal-reads li')).toContainText('Finished')

  // It all comes back after a reload.
  await page.reload()
  await expect(page.getByLabel('Your review or notes')).toHaveValue('A warm listen.')
  await expect(page.getByRole('slider', { name: 'Your rating' })).toHaveValue('4.5')

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByText('Filters').click()
  await page.getByLabel('Favourites only').check()
  await expect(page.locator('.card-title')).toHaveText(['Chorus'])
  await expect(page.locator('.card').getByText('4.5 out of 5 stars')).toBeAttached()
})

test('stats show time read, goals and the year in review', async ({ page }) => {
  // Read a little so there is something to count.
  await openBook(page, 'The Lantern')
  await page.getByRole('link', { name: /^(Read|Resume)/ }).click()
  await expect(page.locator('.reader-status')).toContainText('Chapter')
  await page.getByRole('button', { name: 'Next page' }).click()

  await page.goto('/#/stats')
  await expect(page.getByRole('heading', { level: 1, name: 'Stats' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Time per day' }).getByRole('listitem')).toHaveCount(30)
  await page.getByLabel(`Books to finish in ${new Date().getFullYear()}`).fill('12')
  await page.getByRole('button', { name: 'Save' }).first().click()
  await expect(page.getByRole('progressbar', { name: new RegExp(`of 12 books in ${new Date().getFullYear()}`) })).toBeVisible()

  await page.getByRole('link', { name: new RegExp(`^${new Date().getFullYear()}:`) }).click()
  await expect(page.getByRole('heading', { level: 1, name: `Your ${new Date().getFullYear()} in books` })).toBeVisible()
})

test('reading is logged by hand, counted towards a goal, and planned to a date', async ({ page }) => {
  await page.goto('/#/stats')
  const goals = page.locator('.more-goals')
  await goals.getByLabel('Count').selectOption('minutes')
  await goals.getByLabel('Goal').fill('60')
  await goals.getByRole('button', { name: 'Add goal' }).click()
  await expect(goals.getByRole('progressbar', { name: /^\d+ of 60 minutes this week$/ })).toBeVisible()

  await openBook(page, 'Harbor Notes')
  const journal = page.locator('.journal')
  await journal.getByRole('button', { name: 'Log reading by hand' }).click()
  await journal.getByLabel('Minutes').fill('25')
  await journal.getByRole('button', { name: 'Log it' }).click()
  await expect(journal.getByText('Logged.')).toBeVisible()
  const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)
  await journal.getByLabel('Finish by').fill(day)
  await expect(journal.getByText(/% a day finishes it in|pages a day finishes it in/)).toBeVisible()

  await page.goto('/#/stats')
  await expect(goals.getByRole('progressbar', { name: /^2[5-9] of 60 minutes this week$/ })).toBeVisible()

  await page.locator('.breakdown').getByRole('combobox').selectOption('format')
  await expect(page.locator('.breakdown').getByRole('listitem', { name: /^Ebook: / })).toBeVisible()
  await page.locator('section', { has: page.getByRole('heading', { name: 'Year in review' }) }).getByRole('link').first().click()
  await expect(page.getByRole('table', { name: /finished/ })).toBeVisible()
  const saved = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save as a picture' }).click()
  expect((await saved).suggestedFilename()).toMatch(/^\d{4}-\d{2}\.png$/)
})

test('keeps a person\'s own details about a book, lists them and cites the book', async ({ page }) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('The Drift Net')
  await page.locator('.card-title', { hasText: 'The Drift Net' }).click()

  await page.getByText('Your own details').click()
  await page.getByLabel('Your own status').fill('To lend')
  await page.getByLabel('Your own status').press('Enter')
  await page.getByLabel('New field').fill('Bookclub')
  await page.getByLabel('Its value').fill('March')
  await page.getByRole('button', { name: 'Add field' }).click()
  await expect(page.getByLabel('Bookclub', { exact: true })).toHaveValue('March')

  await page.getByText('Cite or share this book').click()
  await page.getByLabel('Style').selectOption('BibTeX')
  await expect(page.locator('.citation')).toContainText('title = {The Drift Net}')
  await page.getByRole('button', { name: 'QR code', exact: true }).click()
  await expect(page.getByRole('img', { name: 'QR code that opens The Drift Net' })).toBeVisible()
  if (process.env.SHOT_DIR) await page.locator('.journal').screenshot({ path: `${process.env.SHOT_DIR}/own.png` })

  await page.getByRole('link', { name: 'Your lists' }).click()
  await page.getByText('To lend').click()
  await expect(page.getByRole('region', { name: 'Your own status' }).getByRole('link', { name: 'The Drift Net' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Bookclub' })).toBeVisible()

  await page.goto('/#/stats')
  await page.getByLabel('Remind me to read').check()
  await expect(page.getByLabel('At', { exact: true })).toHaveValue('20:00')
  if (process.env.SHOT_DIR) await page.locator('.own-habits').screenshot({ path: `${process.env.SHOT_DIR}/habits.png` })
  await page.getByLabel('Remind me to read').uncheck()
  await expect(page.getByLabel('At', { exact: true })).toBeHidden()
})
