import { expect, test, type Page } from '@playwright/test'
import { chineseEpub } from './fixtures.mjs'

// The book's file is swapped on its way, which the app's own cache would hide.
test.use({ serviceWorkers: 'block' })

async function openLantern(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('quill')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('The Lantern')
  await page.locator('.card-title', { hasText: 'The Lantern' }).click()
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toContainText('%')
}

/** The first paragraph of the open chapter. */
async function line(page: Page) {
  for (const frame of page.frames().slice(1)) {
    const found = await frame
      .evaluate(() => {
        const p = document.querySelector('p')
        return p && { text: p.textContent, font: getComputedStyle(p).fontFamily, lang: document.documentElement.lang, loaded: [...document.fonts].filter((f) => f.family.includes('OpenDyslexic') && f.status === 'loaded').length }
      })
      .catch(() => null)
    if (found) return found
  }
  return null
}

test('a book is read in the dyslexia font that comes with the app', async ({ page }) => {
  await openLantern(page)
  await page.getByRole('button', { name: 'Reading settings' }).click()
  await page.getByRole('combobox', { name: 'Font', exact: true }).selectOption({ label: 'OpenDyslexic, for dyslexia' })
  await expect.poll(async () => (await line(page))?.font).toContain('OpenDyslexic')
  await expect.poll(async () => (await line(page))?.loaded).toBeGreaterThan(0)
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/dyslexia.png` })
  await page.getByRole('combobox', { name: 'Font', exact: true }).selectOption('publisher')
  await expect.poll(async () => (await line(page))?.font).not.toContain('OpenDyslexic')
})

test('a Chinese book is shown in other characters, in the contents and the search too', async ({ page }) => {
  await page.route(/\/api\/v2\/files\/[^/]+(\/[a-z]+)?(\?|$)/, (route) => route.fulfill({ contentType: 'application/epub+zip', body: Buffer.from(chineseEpub()) }))
  await openLantern(page)
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: '第二章 头发' }).click()
  await expect.poll(async () => (await line(page))?.text).toBe('皇后在后面说，里面的头发很干净。')

  await page.getByRole('button', { name: 'Reading settings' }).click()
  await page.getByLabel('Chinese characters').selectOption('Traditional, as in Taiwan')
  await expect.poll(async () => await line(page), { timeout: 15_000 }).toMatchObject({ text: '皇后在後面說，裡面的頭髮很乾淨。' })
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/chinese.png` })
  await page.getByRole('button', { name: 'Contents' }).click()
  await expect(page.getByRole('button', { name: '第二章 頭髮' })).toBeVisible()
  await page.getByRole('button', { name: 'Search in book' }).click()
  await page.getByRole('searchbox').last().fill('頭髮很乾淨')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: '皇后在後面說，裡面的頭髮很乾淨。' })).toHaveCount(2)

  await page.getByRole('button', { name: 'Reading settings' }).click()
  await page.getByLabel('Chinese characters').selectOption('As the book has them')
  await expect.poll(async () => (await line(page))?.text, { timeout: 15_000 }).toBe('皇后在后面说，里面的头发很干净。')
})
