import { expect, test, type Page } from '@playwright/test'

async function openKeeper(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('Keeper')
  await page.locator('.card-title', { hasText: 'The Keeper' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'The Keeper' })).toBeVisible()
}

/**
 * Taps a phrase inside the book, which foliate renders in an iframe within shadow roots. The click
 * is sent inside that document at the phrase's own coordinates, as a finger tap would land.
 */
async function tapText(page: Page, phrase: string) {
  await expect
    .poll(async () => {
      for (const frame of page.frames()) {
        const done = await frame
          .evaluate((p) => {
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              const at = n.textContent!.indexOf(p)
              if (at < 0) continue
              const r = document.createRange()
              r.setStart(n, at)
              r.setEnd(n, at + p.length)
              const b = r.getClientRects()[0]
              const x = b.x + Math.min(b.width / 2, 20)
              const y = b.y + b.height / 2
              const target = document.elementFromPoint(x, y) ?? n.parentElement!
              target.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }))
              return true
            }
            return false
          }, phrase)
          .catch(() => false)
        if (done) return true
      }
      return false
    })
    .toBe(true)
}

test('read-along highlights the narrated sentence, follows the audio and jumps on a tap', async ({ page, browserName }) => {
  await openKeeper(page)
  const panel = page.getByRole('region', { name: 'Read along' })
  await expect(panel.getByRole('status')).toHaveText('Ready: 10 of 10 sentences matched to the audio')
  await expect(panel.getByRole('link', { name: 'Download EPUB with narration' })).toHaveAttribute('href', /\/api\/v2\/readalongs\/.+\/epub\?token=/)
  await panel.getByRole('link', { name: 'Read along' }).click()

  // Opening in read-along mode starts the audiobook at the first sentence on the page.
  const bar = page.locator('.readalong-bar')
  const now = bar.locator('.readalong-now')
  const player = page.getByRole('region', { name: 'Now playing' })
  await expect(player).toBeVisible()
  await expect(now).not.toHaveText(/Loading/)
  await expect(page.getByRole('button', { name: 'Read along', pressed: true })).toBeVisible()

  // "Play from this page" starts at the first sentence on screen (a retry may open elsewhere).
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.locator('.reader-panel').getByRole('button', { name: 'Chapter One' }).click()
  await expect(page.locator('.reader-status')).toContainText('Chapter One')
  await page.getByRole('button', { name: 'Play from this page' }).click()
  await expect(now).toHaveText('Chapter One')

  // Tapping a sentence moves the narration there.
  await tapText(page, 'Outside, the sea')
  await expect(now).toHaveText('Outside, the sea was calm and grey.')
  await expect(player.locator('.mp-time')).toHaveText(/^1:3\d \/ 5:00$/)

  // Moving the audio to the next chapter turns the book to it.
  await player.getByRole('combobox', { name: 'Chapter' }).selectOption({ index: 1 })
  await expect(now).toHaveText('Chapter Two')
  await expect(page.locator('.reader-status')).toContainText('Chapter Two')

  // The sentence is drawn with the highlight API where the browser has it.
  let painted: string | null = null
  for (const frame of page.frames()) {
    const text = await frame
      .evaluate(() => {
        const h = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights?.get('bnx-readalong')
        return h ? [...h].map((r) => r.toString()).join('') : null
      })
      .catch(() => null)
    if (text) painted = text
  }
  // Chromium has had the highlight API longest; other engines may use the overlay fallback.
  if (browserName === 'chromium' || painted !== null) expect(painted).toBe('Chapter Two')

  // Switching read-along off clears it; the audio keeps playing.
  await page.getByRole('button', { name: 'Read along', pressed: true }).click()
  await expect(bar).toHaveCount(0)
  await expect(player).toBeVisible()
})
