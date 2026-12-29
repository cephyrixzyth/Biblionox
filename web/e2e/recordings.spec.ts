import { expect, test, type Page } from '@playwright/test'

// The server these run against has no ffmpeg on some machines, so what it says about sound is made up here; the pictures are real.
test.use({ serviceWorkers: 'block' })
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

async function openPanel(page: Page, user: string) {
  await page.goto('/')
  await page.getByLabel('Username').fill(user)
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('Four Seabirds')
  await page.locator('.card-title', { hasText: 'Four Seabirds' }).click()
  await expect(page.getByRole('heading', { name: 'Recordings and pictures' })).toBeVisible()
}

test('keeps a picture with a book, shares it with someone, and takes it away', async ({ page, browser, baseURL }) => {
  page.on('dialog', (d) => void d.accept())
  await openPanel(page, 'quill')
  await page.getByLabel('Add a picture').setInputFiles({ name: 'page.png', mimeType: 'image/png', buffer: PNG })
  await page.getByLabel('Name', { exact: true }).fill('The boat')
  await page.getByLabel('Where in the book').fill('page 2')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const mine = page.getByRole('listitem').filter({ hasText: 'The boat' })
  await expect(mine).toContainText('page 2')
  await expect.poll(() => mine.getByRole('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0)

  const other = await (await browser.newContext({ baseURL, serviceWorkers: 'block' })).newPage()
  await openPanel(other, 'pip')
  await expect(other.getByText('The boat')).toHaveCount(0)
  await mine.getByRole('checkbox').click()
  await expect(mine).toContainText('Shared by you')
  await other.reload()
  await expect(other.getByRole('listitem').filter({ hasText: 'The boat' })).toContainText('From quill')
  await expect(other.getByRole('button', { name: 'Delete The boat' })).toHaveCount(0)
  await other.context().close()

  await page.getByRole('button', { name: 'Delete The boat' }).click()
  await expect(mine).toHaveCount(0)
})

test('records with the microphone, pauses, and saves with a name', async ({ page }) => {
  // A tone in place of a microphone, so no browser has to be asked for one.
  await page.addInitScript(() => {
    const media = { getUserMedia: async () => {
      const ctx = new AudioContext()
      const tone = ctx.createOscillator()
      const out = ctx.createMediaStreamDestination()
      tone.connect(out)
      tone.start()
      return out.stream
    } }
    Object.defineProperty(navigator, 'mediaDevices', { value: media, configurable: true })
  })
  const items: object[] = []
  let sent: { size: number; about: string } | null = null
  await page.route('**/api/v2/works/*/media**', async (route) => {
    const req = route.request()
    if (req.method() === 'GET') return route.fulfill({ json: { canAdd: true, canRecord: true, items } })
    const about = new URL(req.url()).searchParams
    sent = { size: req.postDataBuffer()?.length ?? 0, about: about.toString() }
    items.push({ id: 'one', kind: 'audio', title: about.get('title'), place: null, shared: about.get('shared') === '1', seconds: 2, createdAt: new Date().toISOString(), mine: true, by: 'quill' })
    return route.fulfill({ status: 201, json: items[0] })
  })
  await openPanel(page, 'quill')
  const can = await page.evaluate(async () => {
    if (typeof MediaRecorder === 'undefined' || typeof AudioContext === 'undefined') return false
    try {
      new MediaRecorder(await navigator.mediaDevices.getUserMedia({ audio: true }))
      return true
    } catch {
      return false
    }
  })
  test.skip(!can, 'This browser build cannot record')
  await page.getByRole('button', { name: 'Record', exact: true }).click()
  const timer = page.getByRole('timer')
  await expect(timer).toHaveText('Recording 0:01', { timeout: 5000 })
  await page.getByRole('button', { name: 'Pause' }).click()
  const paused = await timer.textContent()
  expect(paused).toContain('Paused at')
  await page.waitForTimeout(1500)
  await expect(timer).toHaveText(paused!)
  await page.getByRole('button', { name: 'Go on' }).click()
  await page.getByRole('button', { name: 'Finish' }).click()
  await expect(page.getByLabel('Listen to your recording')).toBeVisible()
  await page.getByLabel('Name', { exact: true }).fill('Chapter one')
  await page.getByLabel('Share with everyone here').check()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/recording.png` })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Chapter one' })).toContainText('Shared by you')
  expect(sent!.size).toBeGreaterThan(500)
  expect(sent!.about).toContain('kind=audio')
})
