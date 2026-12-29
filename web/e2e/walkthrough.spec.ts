import { expect, test, type Page } from '@playwright/test'

// In WebKit, requests skip the answer given below once the offline copy has taken over the page.
test.use({ serviceWorkers: 'block' })

// The test server runs with WALKTHROUGH=off so other tests aren't greeted by it. Here the answer
// about what this person has seen is given as a normal server would give it.
async function signIn(page: Page, seen: Record<string, number> = {}) {
  await page.route('**/api/v2/me/preferences', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), tour: seen } })
  })
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

const card = (page: Page) => page.getByRole('dialog')

test('an admin is offered the walkthrough on first sign-in and can take all of it', async ({ page }) => {
  await signIn(page)
  await expect(card(page).getByRole('heading', { name: 'Welcome to Biblionox, reader' })).toBeVisible()
  const saved = page.waitForRequest((r) => r.url().endsWith('/api/v2/me/preferences') && r.method() === 'PUT')
  await card(page).getByRole('button', { name: 'Full walkthrough' }).click()
  // The answer is remembered for both parts as soon as it is given.
  expect((await saved).postDataJSON()).toEqual({ tour: { admin: 1, user: 1 } })

  await expect(card(page).getByText('Setting up the server · Step 1 of 17')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: 'Admin' })).toBeVisible()
  const titles: string[] = []
  for (let i = 1; i <= 17; i++) {
    await expect(card(page).getByText(`Step ${i} of 17`)).toBeVisible()
    titles.push((await card(page).getByRole('heading').textContent()) ?? '')
    // The card stays on screen whatever it points at.
    await expect(card(page)).toBeInViewport({ ratio: 1 })
    if (i === 3) await expect(page.getByRole('link', { name: 'Duplicates' })).toBeVisible()
    if (i === 4) await expect(page.getByRole('link', { name: 'Requests' })).toBeVisible()
    if (i === 14) await expect(page.getByRole('heading', { level: 1, name: 'E-readers and apps' })).toBeVisible()
    await card(page).getByRole('button', { name: i === 17 ? 'Finish' : 'Next', exact: true }).click()
  }
  expect(new Set(titles).size).toBe(17)
  await expect(card(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
})

test('the walkthrough can be skipped, moved through by keyboard, and started again from the profile menu', async ({ page }) => {
  await signIn(page)
  const saved = page.waitForRequest((r) => r.url().endsWith('/api/v2/me/preferences') && r.method() === 'PUT')
  await card(page).getByRole('button', { name: 'Skip the walkthrough' }).click()
  expect((await saved).postDataJSON()).toEqual({ tour: { admin: 1, user: 1 } })
  await expect(card(page)).toHaveCount(0)

  await page.getByRole('button', { name: 'Your profile' }).click()
  await page.getByRole('button', { name: 'Take the walkthrough' }).click()
  await card(page).getByRole('button', { name: 'Everyday use only' }).click()
  await expect(card(page).getByText('Step 1 of 12')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(card(page).getByRole('heading', { name: 'Search everything' })).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(card(page).getByRole('heading', { name: 'Home' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
})

test('someone who has seen it is not asked again', async ({ page }) => {
  await signIn(page, { admin: 1, user: 1 })
  await page.goto('/#/library')
  await expect(page.locator('.card-title').first()).toBeVisible()
  await expect(card(page)).toHaveCount(0)
})

for (const [name, viewport] of [
  ['a phone', { width: 390, height: 844 }],
  ['a tablet', { width: 820, height: 1180 }]
] as const) test(`on ${name} the menu slides in for the steps about it`, async ({ page }) => {
  await page.setViewportSize(viewport)
  await signIn(page)
  await card(page).getByRole('button', { name: 'Everyday use only' }).click()
  for (let i = 1; i <= 4; i++) await card(page).getByRole('button', { name: 'Next', exact: true }).click()
  await expect(card(page).getByRole('heading', { name: 'Other ways to browse' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Series' })).toBeInViewport()
  await expect(card(page)).toBeInViewport({ ratio: 1 })
  await card(page).getByRole('button', { name: 'End walkthrough' }).click()
  await expect(page.getByRole('link', { name: 'Series' })).not.toBeInViewport()
})

test('is not offered over an assistant asking to connect', async ({ page, request }) => {
  const client = (await (await request.post('/oauth/register', { data: { client_name: 'Tour Assistant', redirect_uris: ['http://127.0.0.1:45872/callback'] } })).json()) as { client_id: string }
  const ask = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: 'http://127.0.0.1:45872/callback', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' })
  await signIn(page)
  await expect(card(page)).toBeVisible()
  const asked = page.waitForResponse('**/api/v2/me/preferences')
  await page.goto(`/oauth/authorize?${ask}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Connect an AI assistant' })).toBeVisible()
  await (await asked).finished()
  await expect(card(page)).toBeHidden()
  // It waits for the next page.
  await page.goto('/#/')
  await expect(card(page)).toBeVisible()
})
