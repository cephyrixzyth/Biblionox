import { expect, test } from '@playwright/test'

// Apps made for other servers sign in with the same account, and an admin can shut each way in.
const basic = { Authorization: 'Basic ' + Buffer.from('reader:turn the page').toString('base64') }
const COMICS = '/komga/api/v1/series' // leak-scan:allow

test('an admin turns the comic app address off and on again', async ({ page, request }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()

  const before = await request.get(COMICS, { headers: basic })
  expect(before.status()).toBe(200)
  expect(((await before.json()) as { content: { name: string }[] }).content.length).toBeGreaterThan(0)
  expect((await request.get(COMICS)).status()).toBe(401)

  await page.goto('/#/admin')
  const section = page.getByRole('region', { name: 'Other apps and AI assistants' })
  await expect(section.getByText(/\/mcp$/)).toBeVisible()
  const comics = section.getByLabel('Comic reader apps')
  await expect(comics).toBeChecked()
  await comics.uncheck()
  await expect(section.getByRole('status')).toHaveText('Saved.')
  expect((await request.get(COMICS, { headers: basic })).status()).toBe(404)

  await section.getByLabel('Comic reader apps').check()
  await expect(section.getByRole('status')).toHaveText('Saved.')
  expect((await request.get(COMICS, { headers: basic })).status()).toBe(200)
})
