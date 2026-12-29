import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// The test answers for the shops. Once the app's service worker is running, WebKit sends requests
// through it and past those answers, so it is kept out of these tests.
test.use({ serviceWorkers: 'block' })

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

const offer = (n: number, extra: object = {}) => ({
  key: `shop:${n}`,
  id: String(n),
  title: `Deal Book ${n}`,
  authors: ['Kim Writer'],
  format: 'ebook',
  url: `https://shop.example/${n}`,
  store: 'Example Shop',
  source: 'Example Shop',
  price: { amount: 1.99, currency: 'USD' },
  listPrice: { amount: 12.99, currency: 'USD' },
  discountPercent: 85,
  ownedWorkId: null,
  ...extra
})

/** The test server has the shop rows off; here the browser is told they're on, with set answers. */
async function fakeShops(page: Page) {
  await page.route('**/api/v2/home', async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, discovery: { enabled: true, sources: { 'deals-digital': 1, free: 1, 'deals-print': 0 } } } })
  })
  await page.route('**/api/v2/discover/deals-digital*', (route) =>
    route.fulfill({ json: { shelf: 'deals-digital', pending: false, problems: [], items: [offer(1), offer(2, { format: 'audiobook', discountPercent: 60, price: { amount: 4, currency: 'USD' }, listPrice: { amount: 10, currency: 'USD' } })] } })
  )
  await page.route('**/api/v2/discover/free*', (route) =>
    route.fulfill({
      json: {
        shelf: 'free',
        pending: false,
        problems: [],
        items: [offer(3, { title: 'Free Classic', price: { amount: 0, currency: 'USD' }, listPrice: undefined, discountPercent: null, store: 'Free Site', download: { url: 'https://free.example/3.epub', type: 'epub' } })]
      }
    })
  )
}

test('home shows library rows, deals and free books, and can be rearranged', async ({ page }) => {
  await fakeShops(page)
  await signIn(page)
  const deals = page.getByRole('region', { name: 'Ebook and audiobook deals' })
  await expect(deals.getByRole('link', { name: /Deal Book 1 .*Example Shop \(opens in a new tab\)$/ })).toHaveAttribute('target', '_blank')
  await expect(deals.getByText('85% off')).toBeVisible()
  const free = page.getByRole('region', { name: 'Free books to download' })
  await expect(free.getByRole('button', { name: 'Add to library' })).toBeVisible()
  // No source fills print deals yet, so the admin sees how to turn one on.
  await expect(page.getByRole('region', { name: 'Printed book deals' }).getByText(/Turn on a source in Admin/)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Recently added' })).toBeVisible()

  const a11y = await new AxeBuilder({ page }).include('main').analyze()
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([])

  await page.getByRole('button', { name: 'Customise Home' }).click()
  await page.getByRole('checkbox', { name: 'Printed book deals' }).uncheck()
  await page.getByRole('button', { name: 'Move Ebook and audiobook deals up' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('region', { name: 'Printed book deals' })).toHaveCount(0)
  const headings = await page.locator('main h2').allTextContents()
  expect(headings.indexOf('Ebook and audiobook deals')).toBeLessThan(headings.indexOf('Recently added'))

  // Put it back for the other tests.
  await page.getByRole('button', { name: 'Customise Home' }).click()
  await page.getByRole('button', { name: 'Back to the default' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('region', { name: 'Printed book deals' })).toBeVisible()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('admins set up home page sources', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/admin')
  const section = page.getByRole('region', { name: 'Home page sources' })
  await expect(section.getByText('Project Gutenberg', { exact: true })).toBeVisible()
  await expect(section.getByText('Deal feeds', { exact: true })).toBeVisible()
  await section.getByLabel('Smallest discount shown as a deal, in percent').fill('40')
  await section.getByRole('button', { name: 'Save' }).first().click()
  await expect(section.getByText('Saved.', { exact: true })).toBeVisible()
})

test('best sellers link to the copy here, or can be asked for', async ({ page }) => {
  await page.route('**/api/v2/home', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), discovery: { enabled: true, sources: { popular: 1 } } } })
  })
  const plain = { price: undefined, listPrice: undefined, discountPercent: null, store: 'Chart' }
  await page.route('**/api/v2/discover/popular*', (route) => route.fulfill({ json: { shelf: 'popular', pending: false, problems: [], items: [offer(1, { ...plain, title: 'Here Already', ownedWorkId: 'w1' }), offer(2, { ...plain, title: 'Top Seller' })] } }))
  let sent: unknown = null
  await page.route('**/api/v2/requests', (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    sent = route.request().postDataJSON()
    return route.fulfill({ status: 201, json: {} })
  })
  await signIn(page)
  const row = page.getByRole('region', { name: 'Popular right now' })
  await expect(row.getByText('Free', { exact: true })).toHaveCount(0)
  await expect(row.getByRole('link', { name: 'In your library' })).toHaveAttribute('href', '#/work/w1')
  await row.getByRole('button', { name: 'Ask for Top Seller' }).click()
  await expect(row.getByText('Asked for')).toBeVisible()
  expect(sent).toMatchObject({ format: 'ebook', title: 'Top Seller', author: 'Kim Writer' })
})
