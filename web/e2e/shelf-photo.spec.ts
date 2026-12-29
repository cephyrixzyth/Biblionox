import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

test('books are added from a photo of a shelf, once they are checked', async ({ page }) => {
  await page.route('**/api/v2/reading/features', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), guide: true } })
  })
  let sent = ''
  await page.route('**/api/v2/physical/shelf-photo', (route) => {
    // WebKit doesn't tell a test what a sent file holds.
    sent = route.request().postDataBuffer()?.subarray(0, 3).toString('hex') ?? 'unseen'
    return route.fulfill({ json: { books: [{ title: 'Moon Gardn', authors: ['Lee Leaf'], existing: null }, { title: 'Harbor Notes', authors: [], existing: { workId: 'w1', title: 'Harbor Notes', copies: 1 } }, { title: 'River Atlas', authors: [], existing: null }] } })
  })
  await page.goto('/')
  await page.getByLabel('Username').fill('pip')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await page.goto('/#/physical')
  await page.getByLabel('Scan many in a row').check()
  const picture = await page.screenshot()
  await page.getByLabel('Add from a photo of a shelf').setInputFiles({ name: 'shelf.png', mimeType: 'image/png', buffer: picture })
  const found = page.getByRole('list', { name: 'Books in the photo' })
  await expect(found.getByRole('listitem')).toHaveCount(3)
  // Drawn afresh as a JPEG before it leaves the browser.
  expect(['ffd8ff', 'unseen']).toContain(sent)
  await expect(found.getByRole('checkbox', { name: 'Add Harbor Notes' })).not.toBeChecked()
  await found.getByLabel('Title').first().fill('Moon Garden')
  await found.getByRole('checkbox', { name: 'Add River Atlas' }).uncheck()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/shelf-photo.png`, fullPage: true })
  await page.getByRole('button', { name: 'Add 1 book', exact: true }).click()
  await expect(page.getByText('Added 1 book.')).toBeVisible()
  await page.goto('/#/library')
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('Moon Garden')
  await expect(page.locator('.card-title', { hasText: 'Moon Garden' })).toBeVisible()
})
