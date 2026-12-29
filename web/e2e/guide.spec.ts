import { expect, test, type Page } from '@playwright/test'

async function openBook(page: Page, title: string) {
  await page.goto('/')
  await page.getByLabel('Username').fill('lexi')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library' }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill(title)
  await page.locator('.card-title', { hasText: title }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

async function openLantern(page: Page, chapter: string) {
  await openBook(page, 'The Lantern')
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toContainText('%')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: chapter }).click()
  await expect(page.locator('.reader-status')).toContainText(chapter)
}

test('the recap and guide stop at the reader’s place', async ({ page }) => {
  // At the top of chapter one there is nothing behind the reader.
  await openLantern(page, 'Chapter One')
  await page.getByRole('button', { name: 'Story so far' }).click()
  const panel = page.locator('.guide')
  await expect(panel.getByText('It never covers anything past the page you are on.')).toBeVisible()
  await expect(panel.getByText('The title and author are not sent.')).toBeVisible()
  await panel.getByRole('button', { name: 'Write the recap' }).click()
  await expect(panel.getByText('Read a little further first.')).toBeVisible()

  // At the top of chapter two, chapter one is behind the reader, and the bell that opens chapter two is not.
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter Two' }).click()
  await expect(page.locator('.reader-status')).toContainText('Chapter Two')
  await page.getByRole('button', { name: 'Story so far' }).click()
  await expect(panel.getByText('A quiet lantern story has begun.')).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText('Covers the book up to Chapter One')).toBeVisible()
  await expect(panel).not.toContainText('bell')
  await panel.getByRole('tab', { name: 'Who and what' }).click()
  await expect(panel.getByText('The lantern', { exact: true })).toBeVisible()
  await expect(panel).not.toContainText('bell')
})

test('a PDF has the recap too, up to the page before the open one', async ({ page }) => {
  await openBook(page, 'Slip Ledger')
  await page.getByRole('link', { name: 'Read', exact: true }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 1 of 3')
  await page.getByRole('button', { name: 'Story so far' }).click()
  const panel = page.locator('.guide')
  await expect(panel.getByRole('button', { name: 'Write the recap' })).toBeVisible()
  await page.getByRole('button', { name: 'Next page' }).click()
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.reader-status')).toHaveText('Page 3 of 3')
  await panel.getByRole('button', { name: 'Write the recap' }).click()
  // Pages one and two are behind the reader: two thirds of the text, and not the page that is open.
  await expect(panel.getByText('A quiet lantern story has begun.')).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText('Covers about the first 67% of the book.')).toBeVisible()
})

test('an audiobook with an ebook but no read-along gets the recap by estimate, once the listener agrees', async ({ page }) => {
  await openBook(page, 'The Drift Net')
  await page.getByRole('button', { name: 'Listen' }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await expect.poll(() => page.locator('audio[src]').evaluate((audio: HTMLAudioElement) => audio.readyState >= 2 && !audio.paused)).toBe(true)
  await player.getByRole('button', { name: 'Pause' }).click()
  // Half way through the recording.
  await player.getByRole('slider', { name: 'Position' }).fill('30')
  await player.getByRole('button', { name: 'Story so far' }).click()
  const panel = player.getByRole('region', { name: 'Story so far' })
  await expect(panel.getByText('can only be estimated')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Write the recap' })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Use an estimate' }).click()
  await expect(panel.getByText('It never covers anything you have not heard yet.')).toBeVisible()
  await panel.getByRole('button', { name: 'Write the recap' }).click()
  await expect(panel.getByText('A quiet lantern story has begun.')).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText('Your place is estimated')).toBeVisible()
  // A tenth of the book is held back from the half that has been heard.
  const covers = await panel.getByText(/Covers the book up to|Covers about the first/).textContent()
  expect(Number(/(\d+)%/.exec(covers ?? '')?.[1])).toBeLessThanOrEqual(40)
  await expect(panel.getByText('Nothing you have not heard yet is included.')).toBeVisible()
})

test.describe('the map of who is who', () => {
  test.use({ serviceWorkers: 'block' })
  test('draws those who are named together, and one person alone', async ({ page }) => {
    const who = (name: string, note: string, kind = 'character') => ({ name, kind, aliases: [], notes: [{ chapter: 'One', note }], earlierNotes: 0 })
    await page.route('**/api/v2/files/*/guide*', (route) =>
      route.fulfill({
        json: {
          configured: true,
          available: true,
          state: 'ready',
          waiting: 0,
          error: null,
          covers: { chapter: 'One', fraction: 0.5 },
          recap: { story: 'A story.', recent: [] },
          entries: [
            who('Mira Vale', 'Keeps the light, and is the sister of Tomas.'),
            who('Tomas Vale', 'Mends nets for Captain Orrin.'),
            who('Captain Orrin', 'Runs the ferry, and owes Ines money.'),
            who('Ines Quill', 'Keeps the shop where Mira buys oil.'),
            who('The Net Menders', 'A guild that Tomas belongs to.', 'group'),
            who('Harbour', 'Where they all live.', 'place')
          ]
        }
      })
    )
    await openLantern(page, 'Chapter One')
    await page.getByRole('button', { name: 'Story so far' }).click()
    const panel = page.locator('.guide')
    await panel.getByRole('tab', { name: 'Map' }).click()
    await expect(panel.locator('svg circle')).toHaveCount(5)
    await expect(panel.getByRole('listitem')).toHaveCount(5)
    // Every name is inside the drawing.
    const cut = await panel.locator('svg').evaluate((svg) => {
      const box = svg.getBoundingClientRect()
      return [...svg.querySelectorAll('text')].filter((t) => t.getBoundingClientRect().left < box.left || t.getBoundingClientRect().right > box.right).map((t) => t.textContent)
    })
    expect(cut).toEqual([])
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/map.png` })
    await panel.getByRole('button', { name: 'Ines Quill' }).click()
    await expect(panel.getByRole('listitem')).toHaveCount(2)
    await expect(panel.getByText('Ines Quill and Mira Vale')).toBeVisible()
    await panel.getByRole('button', { name: 'Ines Quill' }).click()
    await expect(panel.getByRole('listitem')).toHaveCount(5)
  })
})
