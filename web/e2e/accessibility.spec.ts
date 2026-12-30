import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// Every page is checked against WCAG 2.2 A and AA rules, in each colour theme.
// Reduced motion keeps colour transitions from being measured half-way.
test.use({ colorScheme: 'light' })
test.beforeEach(async ({ page }) => page.emulateMedia({ reducedMotion: 'reduce' }))
const PAGES = [
  '#/',
  '#/library',
  '#/series',
  '#/authors',
  '#/shelves',
  '#/podcasts',
  '#/stats',
  '#/challenges',
  '#/community',
  '#/achievements',
  `#/year/${new Date().getFullYear()}`,
  '#/physical',
  '#/annotations',
  '#/topics',
  '#/devices',
  '#/vocabulary',
  '#/preferences',
  '#/wanted',
  '#/requests',
  '#/downloads',
  '#/stores',
  '#/catalogues',
  '#/from-web',
  '#/classes',
  '#/browse',
  '#/following',
  '#/pull-list',
  '#/arcs',
  '#/inbox',
  '#/health',
  '#/file-tools',
  '#/doctor',
  '#/sources',
  '#/trackers',
  '#/admin',
  '#/account',
  '#/appearance',
  '#/player'
]

const THEMES = ['dark', 'black', 'light', 'parchment', 'green-lamp', 'tape-room', 'aurora', 'listening-room', 'claret', 'sage', 'harbour', 'rosewater']

async function audit(page: Page, where: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const problems = results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n    ')}`)
  expect(problems, `${where}\n  ${problems.join('\n  ')}`).toEqual([])
}

test('sign-in page', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await audit(page, 'sign-in')
  // With the error showing.
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('not the password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await audit(page, 'sign-in with an error')
})

// Each theme's run signs in as its own admin, so the places it saves in the reader don't change
// what the other specs (signed in as "reader") see.
test.beforeAll(async ({ request }) => {
  const login = await request.post('/api/v2/login', { data: { username: 'reader', password: 'turn the page' } })
  const { token } = (await login.json()) as { token: string }
  for (const theme of THEMES) {
    await request.post('/api/v2/admin/users', { headers: { Authorization: `Bearer ${token}` }, data: { username: `audit-${theme}`, password: 'check every page', role: 'admin' } })
  }
})

for (const theme of THEMES) {
  test(`every page in the ${theme} theme`, async ({ page }) => {
    test.setTimeout(240_000)
    await page.goto('/')
    await page.getByLabel('Username').fill(`audit-${theme}`)
    await page.getByLabel('Password').fill('check every page')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
    await page.getByRole('button', { name: /^Theme: / }).click()
    await page.locator(`.theme-list label:has(input[value="${theme}"])`).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await audit(page, `theme list (${theme})`)
    await page.keyboard.press('Escape')
    for (const hash of PAGES) {
      await page.goto(`/${hash}`)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      // Let lists finish loading so their content is checked too.
      await page.waitForLoadState('networkidle')
      await audit(page, `${hash} (${theme})`)
    }
    // A book page, opened from the library.
    await page.goto('/#/library')
    await page.locator('.card-title').first().click()
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await audit(page, `book page (${theme})`)
    // The reader, with its contents panel open.
    await page.goto('/#/library')
    await page.getByRole('searchbox', { name: 'Search titles' }).fill('The Lantern')
    await page.locator('.card-title', { hasText: 'The Lantern' }).click()
    await page.getByRole('link', { name: 'Read', exact: true }).click()
    await expect(page.locator('.reader-status')).toContainText('Chapter')
    await page.getByRole('button', { name: 'Contents' }).click()
    await audit(page, `reader (${theme})`)
  })
}
