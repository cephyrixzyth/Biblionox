import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

test('asking for a book in your own words', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill('pip')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('navigation').first()).toBeVisible()
  await page.goto('/#/library')
  let wish = ''
  let answers: { work: object; why: string }[] = []
  await page.route('**/api/v2/library/wish', async (route) => {
    wish = route.request().postDataJSON().wish
    await route.fulfill({ json: { books: answers } })
  })

  await page.getByRole('button', { name: 'Ask for a book' }).click()
  const panel = page.getByRole('region', { name: 'Ask for a book' })
  await panel.getByLabel('What do you feel like reading?').fill('something with a lantern')
  await panel.getByRole('button', { name: 'Find books' }).click()
  await expect(panel.getByText('Nothing in your library fits that.')).toBeVisible()
  expect(wish).toBe('something with a lantern')

  answers = [{ work: { id: '00000000-0000-4000-8000-000000000001', title: 'The Lantern', contributors: [{ name: 'Mara Quill', role: 'author' }], formats: ['ebook'], series: [], cover: null }, why: 'A lantern lights the whole story.' }]
  await panel.getByLabel('What do you feel like reading?').press('Enter')
  await expect(panel.getByRole('link', { name: /The Lantern/ })).toHaveAttribute('href', /00000000-0000-4000-8000-000000000001/)
  await expect(panel.getByText('A lantern lights the whole story.')).toBeVisible()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/wish.png` })
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(page.getByRole('button', { name: 'Ask for a book' })).toBeFocused()
})
