import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

test('the words on a comic page are translated when asked', async ({ page }) => {
  await page.route('**/api/v2/reading/features', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), guide: true } })
  })
  const asked: string[] = []
  await page.route('**/api/v2/files/*/pages/*/words', (route) => {
    const at = /pages\/(\d+)/.exec(route.request().url())![1]
    asked.push(`${at} ${route.request().postDataJSON().to}`)
    return route.fulfill({ json: { lines: at === '0' ? [{ text: 'La marea sube', translation: 'The tide is coming in' }] : [] } })
  })
  await page.goto('/')
  await page.getByLabel('Username').fill('pip')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('navigation').first()).toBeVisible()
  await page.goto('/#/library')
  await page.locator('.card-title', { hasText: /^Tides$/ }).first().click()
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  await expect(page.locator('.reader-status')).toContainText('Page 1 of 5')
  await page.getByRole('button', { name: 'Translate the page' }).click()
  const panel = page.getByRole('complementary', { name: 'Translate the page' })
  // Nothing is sent until the button is pressed.
  await expect(panel.getByRole('button', { name: 'Translate this page' })).toBeVisible()
  expect(asked).toEqual([])
  await panel.getByRole('button', { name: 'Translate this page' }).click()
  await expect(panel.getByText('The tide is coming in')).toBeVisible()
  await expect(panel.getByText('La marea sube')).toBeVisible()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/comic-words.png` })
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(panel.getByText('The tide is coming in')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Translate this page' }).click()
  await expect(panel.getByText('No words could be read on this page.')).toBeVisible()
  // Turning back shows the page done before, without asking again.
  await page.getByRole('button', { name: 'Previous page' }).click()
  await expect(panel.getByText('The tide is coming in')).toBeVisible()
  expect(asked).toEqual(['0 en', '1 en'])
  await panel.getByLabel('Into').selectOption('fr')
  await expect(panel.getByText('The tide is coming in')).toHaveCount(0)
})
