import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

test.beforeEach(async ({ page }) => signIn(page))

test('the top bar search finds books, people and words inside books, and opens the reader at the words', async ({ page }) => {
  await page.keyboard.press('/')
  await expect(page.getByRole('searchbox', { name: 'Search the library' }).first()).toBeFocused()
  await page.keyboard.type('ada')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible()
  await expect(page.locator('.card-title')).toHaveText(['The Keeper', 'The Lantern'])
  await expect(page.getByRole('link', { name: 'Ada Example', exact: true })).toBeVisible()

  await page.getByRole('searchbox', { name: 'Search the library' }).last().fill('"harbor bell"')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  const inside = page.getByRole('region', { name: 'Inside books' }).or(page.locator('section[aria-labelledby="s-inside"]'))
  await expect(inside.getByText('The Lantern')).toBeVisible()
  await expect(inside.locator('mark')).toHaveText('harbor bell')
  await inside.getByRole('link', { name: /rang twice/ }).click()
  // The reader opens with its search panel showing the match.
  await expect(page.getByRole('searchbox', { name: 'Search in book' }).or(page.locator('.reader-panel input[type=search]'))).toHaveValue('harbor bell')
  await expect(page.locator('.reader-panel').getByRole('button', { name: /harbor bell rang twice/ })).toBeVisible({ timeout: 15_000 })
})

test('the palette offers to search everything', async ({ page }) => {
  await page.keyboard.press('Control+k')
  await page.locator('.palette input').fill('lantern')
  await page.getByRole('option', { name: /Search everything for “lantern”/ }).click()
  await expect(page.locator('.card-title')).toHaveText(['The Lantern'])
})

test('the palette keeps what is typed straight after the shortcut', async ({ page }) => {
  // Shortcut and first letters arrive together, faster than the page can be drawn.
  const typed = await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
    return new Promise<string>((done) =>
      queueMicrotask(() => {
        const box = document.querySelector<HTMLInputElement>('.palette input')
        if (!box || document.activeElement !== box) return done('the box was not ready')
        document.execCommand('insertText', false, 'lantern')
        setTimeout(() => done(box.value), 300)
      })
    )
  })
  expect(typed).toBe('lantern')
})

test('the bell shows unread notifications, and settings choose what arrives', async ({ page }) => {
  const bell = page.getByRole('link', { name: /Notifications, \d+ unread/ })
  await expect(bell).toBeVisible()
  await bell.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible()
  await page.getByRole('button', { name: /^Requested book ready/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Library', exact: true })).toBeVisible()
  await page.goto('/#/notifications')
  await expect(page.getByRole('button', { name: /^Requested book ready/ })).not.toContainText('(unread)')
  await page.getByRole('tab', { name: 'Settings' }).click()
  const added = page.getByLabel('A new book was added: On your phone')
  await expect(added).not.toBeChecked()
  await added.check()
  await expect(added).toBeChecked()
  await page.getByRole('button', { name: 'Send a test' }).click()
  await expect(page.getByText('Test sent to the app, your phones and your channels.')).toBeVisible()
  await expect(bell).toBeVisible()
  // Admins can add outside services; the form asks for what each one needs.
  await page.getByRole('combobox', { name: 'Kind' }).selectOption({ label: 'ntfy' })
  await expect(page.getByLabel(/^Topic/)).toBeVisible()
  await page.getByRole('tab', { name: 'All notifications' }).click()
  await expect(page.getByRole('button', { name: /^Test notification.*Unread/i })).toBeVisible()
})
