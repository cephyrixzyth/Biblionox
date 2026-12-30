import { expect, test, type Page } from '@playwright/test'

async function openBook(page: Page, title: string, user = 'quill') {
  await page.goto('/')
  await page.getByLabel('Username').fill(user)
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill(title)
  await page.locator('.card-title', { hasText: title }).first().click()
  await expect(page.getByRole('heading', { name: 'Start with a tag or a link' })).toBeVisible()
}

test('a link opens an ebook at once, and is written to a tag', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { NDEFReader: unknown; wrote: unknown }
    w.NDEFReader = class {
      async write(message: unknown) {
        w.wrote = message
      }
    }
  })
  await openBook(page, 'Four Seabirds')
  const link = await page.getByLabel('Link', { exact: true }).inputValue()
  await page.getByRole('button', { name: 'Write it to an NFC tag' }).click()
  await expect(page.getByText('Written. Tap the tag')).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { wrote: unknown }).wrote)).toEqual({ records: [{ recordType: 'url', data: link }] })
  await page.goto(link)
  await expect(page).toHaveURL(/#\/read\//)
  await expect(page.locator('.reader-status')).toContainText('%')
  await page.goto(link.replace(/[^/]+$/, 'nothing-here'))
  await expect(page.getByRole('alert')).toContainText('no copy you can open')
})

test('a link goes on with an audiobook, and tapping it again does not start it over', async ({ page }) => {
  await openBook(page, 'The Keeper')
  await page.getByRole('combobox', { name: 'Copy' }).selectOption({ label: 'Audiobook' })
  const link = await page.getByLabel('Link', { exact: true }).inputValue()
  await page.goto(link)
  const press = page.getByRole('button', { name: 'Play', exact: true }).first()
  const pause = page.getByRole('button', { name: 'Pause' }).first()
  // Where the browser wants a press first, it is there to be given. Where it doesn't, Play is
  // there only until the sound starts, and may go just as it is pressed.
  await expect(async () => {
    if (!(await pause.isVisible())) await press.click({ timeout: 1000 })
    await expect(pause).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 20_000 })
  await expect(page).toHaveURL(/#\/work\//)
  await expect(page.getByRole('heading', { level: 1, name: 'The Keeper' })).toBeVisible()
  await page.evaluate((to) => (location.hash = to), new URL(link).hash)
  await expect(page).toHaveURL(/#\/work\//)
  await expect(pause).toBeVisible()
})

test('books shared from another app wait to be added', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium lets an installed app be shared to')
  // The test server has no inbox folder set up.
  await page.route('**/api/v2/uploads', (route) => route.fulfill({ json: { allowed: true, ready: true, maxSize: 1e9, partSize: 1e6, types: ['.epub'], unfinished: [] } }))
  await openBook(page, 'Four Seabirds', 'reader')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  // What the phone does: a form with the files, sent to the address in the manifest.
  await page.evaluate(() => {
    const form = document.createElement('form')
    form.method = 'post'
    form.action = 'share-books'
    form.enctype = 'multipart/form-data'
    const input = document.createElement('input')
    input.type = 'file'
    input.name = 'books'
    const list = new DataTransfer()
    list.items.add(new File(['not really a book'], 'The Shared Bell.epub'))
    input.files = list.files
    form.append(input)
    document.body.append(form)
    form.submit()
  })
  await expect(page).toHaveURL(/#\/add-books/)
  await expect(page.getByText('From another app: The Shared Bell.epub')).toBeVisible()
  await page.getByRole('button', { name: 'Not now' }).click()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByText('From another app')).toHaveCount(0)
})

test('an article shared from another app waits to be saved', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium lets an installed app be shared to')
  await openBook(page, 'Four Seabirds', 'reader')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await page.evaluate(() => {
    const form = document.createElement('form')
    form.method = 'post'
    form.action = 'share-books'
    form.enctype = 'multipart/form-data'
    for (const [name, value] of [['title', 'On Tides'], ['text', 'Worth reading: https://example.com/tides?a=1&b=2']]) {
      const input = document.createElement('input')
      input.name = name
      input.value = value
      form.append(input)
    }
    document.body.append(form)
    form.submit()
  })
  await expect(page.locator('input[value="https://example.com/tides?a=1&b=2"]')).toBeVisible()
})
