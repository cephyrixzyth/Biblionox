import { expect, test, type Page } from '@playwright/test'

test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chrome and Edge can write to a folder')

/** The browser's own private folder stands in for the e-reader's drive. */
async function plugIn(page: Page, folders: string[]) {
  await page.addInitScript(() => Object.assign(window, { showDirectoryPicker: () => navigator.storage.getDirectory() }))
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('navigation').first()).toBeVisible()
  await page.evaluate(async (names) => {
    const root = await navigator.storage.getDirectory()
    for (const n of names) await root.getDirectoryHandle(n, { create: true })
  }, folders)
}
const files = (page: Page, folder: string) =>
  page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory()
    const dir = name ? await root.getDirectoryHandle(name) : root
    const out: { name: string; size: number; start: string }[] = []
    for await (const h of (dir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values())
      if (h.kind === 'file') {
        const f = await (h as FileSystemFileHandle).getFile()
        out.push({ name: f.name, size: f.size, start: await f.slice(0, 2).text() })
      }
    return out
  }, folder)
const open = async (page: Page, title: string) => {
  await page.goto('/#/library')
  await page.getByRole('link', { name: new RegExp(title) }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

test('a book goes onto a plugged-in Kobo as a KEPUB, once', async ({ page }) => {
  await plugIn(page, ['.kobo'])
  await open(page, 'The Lantern')
  const button = page.getByRole('button', { name: 'Copy to an e-reader' })
  await button.click()
  await expect(page.getByText('Copied 1 book. They are in the Biblionox folder on the Kobo.')).toBeVisible()
  const made = await files(page, 'Biblionox')
  expect(made).toHaveLength(1)
  expect(made[0].name).toMatch(/^The Lantern.*\.kepub\.epub$/)
  expect(made[0].start).toBe('PK')
  await button.click()
  await expect(page.getByText('Copied 0 books. 1 was already there.')).toBeVisible()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/usb-book.png` })
})

test('several books picked in the library go onto a Kindle, and one it cannot open is named', async ({ page }) => {
  await plugIn(page, ['system', 'documents'])
  await page.goto('/#/library')
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  for (const title of ['The Lantern', 'Gulls', 'Harbor Notes']) await page.locator('.pick-target', { hasText: title }).first().click()
  await page.getByRole('button', { name: 'Copy to an e-reader' }).click()
  await expect(page.getByText(/^Copied 2 books\. They are in the documents folder on the Kindle/)).toBeVisible()
  await expect(page.getByText('Gulls: There is no copy this e-reader can open.')).toBeVisible()
  expect((await files(page, 'documents')).map((f) => f.name.split('.').pop()).sort()).toEqual(['mobi', 'pdf'])
  if (process.env.SHOT_DIR) await page.locator('.selection-bar').screenshot({ path: `${process.env.SHOT_DIR}/usb-many.png` })
})
