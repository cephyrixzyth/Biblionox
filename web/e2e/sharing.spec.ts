import { expect, test } from '@playwright/test'

test('a share link shows one book to someone without an account, until it is stopped', async ({ page, browser, baseURL }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('navigation').first()).toBeVisible()

  await page.goto('/#/admin')
  const on = page.getByLabel('Let members and admins make share links')
  // Ticked once the server has saved it.
  await on.click()
  await expect(on).toBeChecked()
  const withFiles = page.getByLabel('Let a link offer the book’s files too')
  await withFiles.click()
  await expect(withFiles).toBeChecked()

  const id = await page.evaluate(async () => {
    const res = await fetch('/api/v2/works?q=Harbor', { headers: { Authorization: `Bearer ${localStorage.getItem('biblionox.token')}` } })
    return (await res.json()).works[0].id as string
  })
  await page.goto(`/#/work/${id}`)
  await page.getByRole('button', { name: 'Share link', exact: true }).click()
  await page.getByLabel('Let them download the files').check()
  await page.getByRole('button', { name: 'Make a link' }).click()
  const url = await page.locator('.share-links input[readonly]').inputValue()
  expect(url).toContain('/#/shared/')
  await expect(page.getByText(/Not opened yet · ends .* · with files/)).toBeVisible()

  // Someone else's browser, not signed in.
  const other = await browser.newContext({ baseURL })
  const visitor = await other.newPage()
  await visitor.goto(url.replace(/^https?:\/\/[^/]+/, ''))
  await expect(visitor.getByRole('heading', { name: 'Harbor Notes' })).toBeVisible()
  const [download] = await Promise.all([visitor.waitForEvent('download'), visitor.getByRole('link', { name: 'Download' }).click()])
  expect(download.suggestedFilename()).toMatch(/\.pdf$/)

  await page.getByRole('button', { name: 'Stop this link' }).click()
  await expect(page.getByRole('button', { name: 'Stop this link' })).toHaveCount(0)
  await visitor.reload()
  await expect(visitor.getByRole('heading', { name: 'This link has stopped working.' })).toBeVisible()
  await other.close()
})

test('a page about your reading shows what you tick, to someone without an account', async ({ page, browser, baseURL }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('navigation').first()).toBeVisible()
  await page.evaluate(async () => {
    const headers = { Authorization: `Bearer ${localStorage.getItem('biblionox.token')}`, 'Content-Type': 'application/json' }
    const ask = (path: string, method = 'GET', body?: object) => fetch(`/api/v2${path}`, { method, headers, body: body && JSON.stringify(body) }).then((r) => r.json())
    await ask('/admin/share-links', 'PUT', { enabled: true })
    const id = (await ask('/works?q=Tides')).works[0].id
    await ask(`/journal/works/${id}`, 'PATCH', { favourite: true, rating: 4 })
  })

  await page.goto('/#/stats')
  await page.getByRole('button', { name: 'Page about my reading' }).click()
  const make = page.getByRole('button', { name: 'Make a link' })
  await expect(make).toBeDisabled()
  await page.getByLabel('Name to show').fill('Mo')
  await page.getByLabel('My favourites').check()
  await page.getByLabel('My stars next to these books').check()
  await make.click()
  const url = await page.locator('.share-links input[readonly]').inputValue()
  if (process.env.SHOT_DIR) await page.locator('.share-links').screenshot({ path: `${process.env.SHOT_DIR}/profile-make.png` })

  const other = await browser.newContext({ baseURL })
  const visitor = await other.newPage()
  await visitor.goto(url.replace(/^https?:\/\/[^/]+/, ''))
  await expect(visitor.getByRole('heading', { name: 'What Mo reads' })).toBeVisible()
  const favourites = visitor.getByRole('region', { name: 'Favourites' })
  await expect(favourites.getByText('Tides').last()).toBeVisible()
  await expect(favourites.getByRole('img', { name: '4 out of 5 stars' }).first()).toBeVisible()
  await expect(visitor.getByRole('heading', { name: 'Reading now' })).toHaveCount(0)
  if (process.env.SHOT_DIR) await visitor.screenshot({ path: `${process.env.SHOT_DIR}/profile-page.png` })
  await other.close()
  await page.getByRole('button', { name: 'Stop this link' }).click()
  await expect(page.getByRole('button', { name: 'Stop this link' })).toHaveCount(0)
})
