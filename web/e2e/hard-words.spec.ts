import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

test('hard words are pointed out, with a hint when pressed', async ({ page }) => {
  const asked: { level: number; language: string; words: string[] }[] = []
  await page.route('**/api/v2/reading/hard-words', (route) => {
    asked.push(route.request().postDataJSON())
    return route.fulfill({ json: { ready: true, words: { lantern: 'A case with a light inside.' } } })
  })
  await page.goto('/')
  await page.getByLabel('Username').fill('quill')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('The Lantern')
  await page.locator('.card-title', { hasText: 'The Lantern' }).click()
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toContainText('%')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByRole('button', { name: 'Chapter One' }).click()
  await expect(page.locator('.reader-status')).toContainText('Chapter One')
  expect(asked).toHaveLength(0)

  await page.getByRole('button', { name: 'Reading settings' }).click()
  await page.getByLabel('Point out hard words').selectOption({ label: 'Some' })
  await expect.poll(() => asked.length).toBeGreaterThan(0)
  expect(asked[0]).toMatchObject({ level: 2 })
  expect(asked[0].words).toContain('lantern')
  await page.getByRole('button', { name: 'Reading settings' }).click()

  // Where a "lantern" that is on the page stands, in the window.
  const spot = async () => {
    for (const frame of page.frames().slice(1)) {
      const at = await frame.evaluate(() => {
        const walker = document.createTreeWalker(document.body, 4)
        const outer = window.frameElement!.getBoundingClientRect()
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.nodeValue!.indexOf('lantern')
          if (i < 0) continue
          const range = document.createRange()
          range.setStart(n, i)
          range.setEnd(n, i + 7)
          const r = range.getBoundingClientRect()
          const x = r.left + r.width / 2 + outer.left
          const y = r.top + r.height / 2 + outer.top
          if (r.width && x > 80 && x < 900 && y > 250 && y < 650) return { x, y, marked: !!(CSS as unknown as { highlights: Map<string, unknown> }).highlights.get('bnx-hard-word') }
        }
        return null
      }).catch(() => null)
      if (at) return at
    }
    return null
  }
  await expect.poll(async () => (await spot())?.marked).toBe(true)
  // Closing the settings makes the page wider, and its text is set anew a moment later.
  const settled = async () => {
    let last = ''
    await expect
      .poll(
        async () => {
          const before = last
          last = JSON.stringify(await spot())
          return last !== 'null' && last === before
        },
        { intervals: [500] }
      )
      .toBe(true)
    return (await spot())!
  }
  const at = await settled()
  await page.mouse.click(at.x, at.y)
  const hint = page.locator('.hard-hint')
  await expect(hint).toContainText('lantern A case with a light inside.')
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/hard.png` })
  await hint.getByRole('button', { name: 'More about it' }).click()
  await expect(hint).toBeHidden()
  await expect(page.getByText('A case with a light inside, carried by hand.')).toBeVisible()

  // Turning the page puts a hint away. So does setting the page anew, which the panel that opened
  // causes up to a second later on a slow computer; the word is then pressed again.
  await expect(async () => {
    const again = await settled()
    await page.mouse.click(again.x, again.y)
    await expect(hint).toBeVisible({ timeout: 1000 })
  }).toPass()
  await page.keyboard.press('ArrowRight')
  await expect(hint).toBeHidden()
})
