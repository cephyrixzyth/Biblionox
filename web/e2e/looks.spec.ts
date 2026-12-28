import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// Every look keeps the pages readable and in reach, with a dark theme and a light one.
test.describe.configure({ mode: 'parallel' })
test.use({ colorScheme: 'light' })
test.beforeEach(async ({ page }) => page.emulateMedia({ reducedMotion: 'reduce' }))

const LOOKS = ['library', 'old-books', 'card-catalogue', 'comic', 'tape-shelf', 'gallery']
const PAGES = ['#/', '#/series', '#/authors', '#/shelves', '#/podcasts', '#/stats', '#/community', '#/achievements', '#/preferences', '#/admin', '#/search/lantern']

async function signIn(page: Page, look: string, theme: string) {
  await page.addInitScript(
    ([l, t]) => {
      localStorage.setItem('look', l)
      localStorage.setItem('theme', t)
    },
    [look, theme]
  )
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

async function audit(page: Page, where: string) {
  // A spine under the pointer slides out over its neighbours.
  await page.mouse.move(0, 0)
  await page.waitForLoadState('networkidle')
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const problems = results.violations.map((v) => `${v.id}: ${v.help}\n    ${v.nodes.slice(0, 4).map((n) => `${n.target.join(' ')} ${n.any[0]?.message ?? ''}`).join('\n    ')}`)
  expect.soft(problems, `${where}\n  ${problems.join('\n  ')}`).toEqual([])
}

for (const look of LOOKS)
  for (const theme of ['dark', 'parchment'])
    test(`the ${look} look with the ${theme} theme`, async ({ page }) => {
      test.setTimeout(150_000)
      await signIn(page, look, theme)
      await expect(page.locator('html')).toHaveAttribute('data-look', look)
      for (const hash of PAGES) {
        await page.goto(`/${hash}`)
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await audit(page, `${hash} (${look}, ${theme})`)
      }
      await page.goto('/#/library')
      for (const view of ['List', 'Spines', 'Covers']) {
        await page.getByRole('button', { name: view, exact: true }).click()
        await expect(page.locator('.card-title').first()).toBeVisible()
        await audit(page, `library as ${view} (${look}, ${theme})`)
      }
      await page.locator('.card a', { hasText: 'The Lantern' }).click()
      await expect(page.getByRole('heading', { level: 1, name: 'The Lantern' })).toBeVisible()
      await audit(page, `book page (${look}, ${theme})`)
    })

test('no look makes a phone page wider than the screen', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 360, height: 740 })
  await signIn(page, 'modern', 'dark')
  for (const look of LOOKS) {
    await page.evaluate((l) => (document.documentElement.dataset.look = l), look)
    for (const hash of ['#/', '#/library', '#/series', '#/admin']) {
      await page.goto(`/${hash}`)
      await page.waitForLoadState('networkidle')
      const over = await page.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth, document.getElementById('main')!.scrollWidth - document.getElementById('main')!.clientWidth))
      expect.soft(over, `${hash} (${look})`).toBeLessThanOrEqual(1)
    }
  }
})

test('a look is picked beside the colours, is remembered, and leaves them alone', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-look', 'modern')
  const theme = await html.getAttribute('data-theme')
  await page.getByRole('button', { name: /^Theme: / }).click()
  await page.locator('.look-list label', { hasText: 'Old books' }).click()
  await expect(html).toHaveAttribute('data-look', 'old-books')
  await page.reload()
  await expect(html).toHaveAttribute('data-look', 'old-books')
  await expect(html).toHaveAttribute('data-theme', theme!)
})

test('a spine opens its book from the keyboard', async ({ page }) => {
  await signIn(page, 'modern', 'dark')
  await page.goto('/#/library')
  await page.getByRole('button', { name: 'Spines', exact: true }).click()
  const spine = page.locator('.spine-row .card a', { hasText: 'The Lantern' })
  await spine.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: 'The Lantern' })).toBeVisible()
})

test('books can be picked by their spines, and the cover size counts in a look with its own grid', async ({ page }) => {
  await signIn(page, 'gallery', 'dark')
  await page.goto('/#/library')
  await page.getByRole('button', { name: 'Covers', exact: true }).click()
  const columns = () => page.locator('.grid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
  await page.locator('.grid').evaluate((el) => (el.className = 'grid covers-l'))
  const large = await columns()
  await page.locator('.grid').evaluate((el) => (el.className = 'grid covers-s'))
  expect(await columns()).toBeGreaterThan(large)

  await page.getByRole('button', { name: 'Spines', exact: true }).click()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('.spine-row .pick-target', { hasText: 'The Lantern' }).click()
  await expect(page.getByText('1 selected')).toBeVisible()
  await audit(page, 'picking by spines (gallery, dark)')
})
