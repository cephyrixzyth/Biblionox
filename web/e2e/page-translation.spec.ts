import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

test('the open page is shown with its translation, and follows as pages turn', async ({ page }) => {
  await page.route('**/api/v2/reading/features', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), translate: { languages: [{ code: 'es', name: 'Spanish' }, { code: 'fr', name: 'French' }] } } })
  })
  const asked: { text: string; target: string }[] = []
  await page.route('**/api/v2/translate', (route) => {
    const b = route.request().postDataJSON()
    asked.push(b)
    return route.fulfill({ json: { text: `[${b.target}] ${b.text}`, detected: 'en' } })
  })
  await page.goto('/')
  await page.getByLabel('Username').fill('quill')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('The Lantern')
  await page.locator('.card-title', { hasText: 'The Lantern' }).click()
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toContainText('%')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter One' }).click()
  await page.getByRole('button', { name: 'Translate', exact: true }).click()
  await page.getByLabel('The whole page, as I read').check()
  await page.getByLabel('Into').selectOption('fr')
  const panel = page.locator('.page-translation')
  await expect(panel.getByText('[fr] Paragraph 1 of the quiet lantern story', { exact: false }).first()).toBeVisible()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/bilingual.png` })
  // With the keyboard on the tick box, the arrow keys still turn the page.
  await page.getByLabel('The whole page, as I read').focus()
  await page.keyboard.press('ArrowRight')
  await expect(panel.getByText('[fr] Paragraph 1 of', { exact: false })).toHaveCount(0)
  await expect(panel.getByText(/^\[fr\] Paragraph \d+/).first()).toBeVisible()
  // Back again: nothing is asked for twice.
  await expect(panel.locator('[aria-busy]')).toHaveCount(0)
  await page.keyboard.press('ArrowLeft')
  await expect(panel.getByText('[fr] Paragraph 1 of', { exact: false }).first()).toBeVisible()
  const texts = asked.filter((a) => a.target === 'fr').map((a) => a.text)
  expect(new Set(texts).size).toBe(texts.length)
})
