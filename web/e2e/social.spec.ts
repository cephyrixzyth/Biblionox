import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

// Two accounts of their own, so what they share doesn't show up in other specs.
const PAL = { username: 'pal', password: 'reads a lot here' }
const FRIEND = { username: 'friend', password: 'reads along too' }

async function tokenFor(request: APIRequestContext, who: { username: string; password: string }) {
  const login = await request.post('/api/v2/login', { data: who })
  return ((await login.json()) as { token: string }).token
}

test.beforeAll(async ({ request }) => {
  const admin = await tokenFor(request, { username: 'reader', password: 'turn the page' })
  for (const who of [PAL, FRIEND]) await request.post('/api/v2/admin/users', { headers: { Authorization: `Bearer ${admin}` }, data: { ...who, role: 'user' } })
})

async function signIn(page: Page, who: { username: string; password: string }) {
  await page.goto('/')
  await page.getByLabel('Username').fill(who.username)
  await page.getByLabel('Password').fill(who.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

async function openBook(page: Page, title: string) {
  await page.getByRole('link', { name: 'Library' }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill(title)
  await page.locator('.card-title', { hasText: title }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

test.describe.configure({ mode: 'serial' })

test('shares a review, recommends the book and starts reading it together', async ({ page }) => {
  await signIn(page, PAL)
  await page.goto('/#/community')
  await expect(page.getByRole('heading', { level: 1, name: 'Community' })).toBeVisible()
  const share = page.getByLabel('Share my reading with people on this server')
  await expect(share).not.toBeChecked()
  await share.click()
  await expect(share).toBeChecked()

  await openBook(page, 'Tides')
  await page.getByLabel('Your review or notes').fill('Salt and ink.')
  await page.getByRole('button', { name: 'Save review' }).click()
  await expect(page.locator('.journal').getByRole('status')).toHaveText('Saved')

  await page.getByRole('button', { name: 'Recommend', exact: true }).click()
  const recommend = page.getByRole('form', { name: 'Recommend this book' })
  await recommend.getByLabel('friend').check()
  await recommend.getByLabel('A note (optional)').fill('Made me think of you.')
  await recommend.getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.book-social').getByRole('status')).toHaveText('Recommended.')

  await page.getByRole('button', { name: 'Read together' }).click()
  const together = page.getByRole('form', { name: 'Read this book together' })
  await together.getByLabel('friend').check()
  await together.getByLabel('A name for it (optional)').fill('Harbour club')
  await together.getByRole('button', { name: 'Start' }).click()
  await expect(page.locator('.book-social').getByRole('status')).toContainText('Started')

  await page.goto('/#/community')
  await page.getByRole('tab', { name: 'Reading together' }).click()
  const group = page.getByRole('listitem', { name: 'Harbour club' })
  await group.getByRole('button', { name: /Open/ }).click()
  await group.getByLabel('Your note').fill('What a first page.')
  await group.getByRole('button', { name: /Add a note at/ }).click()
  await expect(group.getByText('What a first page.')).toBeVisible()
})

test("sees the other person's activity, recommendation and invitation", async ({ page }) => {
  await signIn(page, FRIEND)
  await page.goto('/#/community')
  const feed = page.getByRole('region', { name: 'Activity' })
  await expect(feed.getByText('pal reviewed')).toBeVisible()
  await expect(feed.getByText('Salt and ink.')).toBeVisible()

  await page.getByRole('tab', { name: 'Recommended' }).click()
  const recs = page.getByRole('region', { name: 'Recommended' })
  await expect(recs.getByText('From pal')).toBeVisible()
  await expect(recs.getByText('Made me think of you.')).toBeVisible()
  await recs.getByRole('button', { name: 'Put away' }).click()
  await expect(recs.getByText('Nobody has recommended a book to you yet')).toBeVisible()

  await page.getByRole('tab', { name: 'Reading together' }).click()
  const group = page.getByRole('listitem', { name: 'Harbour club' })
  await expect(group.getByText("You're invited")).toBeVisible()
  await group.getByRole('button', { name: 'Join' }).click()
  await group.getByRole('button', { name: /Open/ }).click()
  // Written at the very start of the book, so it is open to someone who hasn't begun.
  await expect(group.getByText('What a first page.')).toBeVisible()
})

test('lists achievements with what is earned and what comes next', async ({ page }) => {
  await signIn(page, PAL)
  await page.goto('/#/achievements')
  await expect(page.getByRole('heading', { level: 1, name: 'Achievements' })).toBeVisible()
  const earned = page.getByRole('region', { name: 'Earned' })
  await expect(earned.getByText('First review written')).toBeVisible()
  await expect(earned.getByText('Recommended a book to someone')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Still to earn' }).getByText('First book finished')).toBeVisible()
})
