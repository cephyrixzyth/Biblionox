import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}
// Answers made up here must not be missed because the app's own cache asked for them.
test.use({ serviceWorkers: 'block' })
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

test('a cloud folder is signed in to with a code, which is used once', async ({ page }) => {
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/v2/admin/remote-folders/sign-in', (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>
    sent.push(body)
    return route.fulfill({ json: body.code ? { ticket: 'sealed' } : body.kind === 'dropbox' ? { url: 'https://www.dropbox.com/oauth2/authorize?client_id=key' } : { url: 'https://microsoft.com/devicelogin', userCode: 'ABCD-1234', code: 'long' } })
  })
  await page.route('**/api/v2/admin/remote-folders', (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    sent.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ status: 400, json: { error: 'There is no such folder on the other computer' } })
  })
  await page.goto('/#/admin')
  const box = page.getByRole('region', { name: 'Books on another computer' })
  await box.getByLabel('How it is reached').selectOption('dropbox')
  await box.getByLabel('Folder (leave empty for everything)').fill('/Books')
  await box.getByLabel('App key of your own app').fill('key')
  await box.getByLabel('App secret').fill('hush')
  await box.getByRole('button', { name: 'Get a sign-in link' }).click()
  await expect(box.getByRole('link', { name: 'Sign in to Dropbox and copy the code it shows' })).toHaveAttribute('href', /^https:\/\/www\.dropbox\.com/)
  await box.getByLabel('Code from Dropbox').fill('from-dropbox')
  if (process.env.SHOT_DIR) await box.screenshot({ path: `${process.env.SHOT_DIR}/cloud.png` })
  // The folder is wrong the first time. The code works only once, so it isn't sent again.
  for (const times of [1, 2]) {
    await box.getByRole('button', { name: 'Add and start copying' }).click()
    await expect.poll(() => sent.filter((s) => s.ticket === 'sealed').length).toBe(times)
    await expect(box.getByRole('alert')).toContainText('no such folder')
  }
  expect(sent.filter((s) => s.code)).toEqual([expect.objectContaining({ kind: 'dropbox', username: 'key', password: 'hush', code: 'from-dropbox' })])

  await box.getByLabel('How it is reached').selectOption('onedrive')
  await box.getByLabel('Application (client) ID of your own app').fill('client')
  await box.getByRole('button', { name: 'Get a sign-in link' }).click()
  await expect(box.getByText('ABCD-1234')).toBeVisible()
  await expect(box.getByRole('link', { name: "Open Microsoft's sign-in page" })).toHaveAttribute('href', 'https://microsoft.com/devicelogin')
  await box.getByLabel('How it is reached').selectOption('gdrive')
  await expect(box.getByLabel('Link of the folder')).toBeVisible()
  await expect(box.getByLabel('Key file of the service account (paste all of it)')).toBeVisible()
})
