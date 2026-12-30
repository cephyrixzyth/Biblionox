import { expect, test } from '@playwright/test'

// Answers made up here must not be missed because the app's own cache asked for them.
test.use({ serviceWorkers: 'block' })

test('each character gets a voice in the audiobook made from an ebook', async ({ page }) => {
  let sent: unknown
  const speech = { voices: ['alloy', 'nova', 'onyx'] }
  await page.route('**/api/v2/reading/features', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ json: { ...(await res.json()), speech } })
  })
  await page.route('**/api/v2/works/*/narrations**', (route) => {
    const url = route.request().url()
    if (url.endsWith('/chapters')) return route.fulfill({ json: { chapters: [{ index: 0, title: 'Chapter One', characters: 5000, selected: true }], sample: 'Hello.' } })
    if (url.endsWith('/speakers')) return route.fulfill({ json: { people: [{ name: 'Ann Vale', lines: 31 }, { name: 'Bo', lines: 12 }, { name: 'Cy', lines: 3 }] } })
    if (route.request().method() === 'POST') {
      sent = route.request().postDataJSON()
      return route.fulfill({ status: 202, json: {} })
    }
    return route.fulfill({ json: { configured: true, epubFiles: [], narrations: [] } })
  })
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('The Lantern')
  await page.locator('.card-title', { hasText: 'The Lantern' }).click()

  const panel = page.getByRole('region', { name: 'Make an audiobook with read-aloud voices' })
  await panel.getByLabel('A different voice for each character').check()
  // The narrator's voice is left out, and the others are dealt in turn.
  await expect(panel.getByLabel('Ann Vale')).toHaveValue('nova')
  await expect(panel.getByLabel('Bo 12 lines')).toHaveValue('onyx')
  await expect(panel.getByLabel('Cy')).toHaveValue('nova')
  await panel.getByLabel('Cy').selectOption("The narrator's voice")
  await panel.getByLabel('Everyone else who speaks').selectOption('onyx')
  if (process.env.SHOT_DIR) await panel.screenshot({ path: `${process.env.SHOT_DIR}/cast.png` })
  await panel.getByRole('button', { name: 'Make audiobook' }).click()
  await expect.poll(() => sent).toEqual({ voice: 'alloy', speed: 1, chapters: [0], voices: { people: [{ name: 'Ann Vale', voice: 'nova' }, { name: 'Bo', voice: 'onyx' }], others: 'onyx' } })
})
