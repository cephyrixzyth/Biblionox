import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill('listener')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

async function openBook(page: Page, title: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search titles' }).fill(title)
  await page.locator('.card-title', { hasText: title }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

test.describe.configure({ mode: 'serial' })
test.beforeEach(async ({ page }) => signIn(page))

test('plays the next book in Up next when one ends', async ({ page }) => {
  await openBook(page, 'Echo Two')
  await page.getByRole('button', { name: 'Add to Up next' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Added to Up next' })).toBeVisible()
  await openBook(page, 'Echo One')
  await page.getByRole('button', { name: /^(Listen|Resume at \d+%)$/ }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await expect(player.getByRole('button', { name: 'Up next (1)' })).toBeVisible()
  await player.getByRole('button', { name: 'Up next (1)' }).click()
  await expect(player.getByRole('region', { name: 'Up next' })).toContainText('Echo Two')
  // Jump to the end: Echo Two starts by itself and leaves Up next.
  await expect.poll(() => page.locator('audio[src]').evaluate((audio: HTMLAudioElement) => audio.readyState >= 2 && !audio.paused)).toBe(true)
  await player.getByRole('button', { name: 'Forward 30 seconds' }).click()
  await expect(player.locator('.mp-title strong')).toHaveText('Echo Two', { timeout: 12_000 })
  await expect(player.getByRole('button', { name: 'Up next', exact: true })).toBeVisible()
  await expect(player.getByRole('region', { name: 'Up next' })).toContainText('Nothing in Up next')
})

test('keeps bookmarks with notes and a sleep timer', async ({ page }) => {
  await openBook(page, 'Echo One')
  await page.getByRole('button', { name: /Listen|Resume/ }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await player.getByRole('button', { name: 'Bookmarks' }).click()
  const panel = player.getByRole('region', { name: 'Bookmarks' })
  await panel.getByRole('textbox', { name: 'Note' }).fill('The good bit')
  await panel.getByRole('button', { name: /^Bookmark / }).click()
  await expect(panel.getByText('The good bit')).toBeVisible()
  await panel.getByRole('button', { name: 'Edit note' }).click()
  await panel.getByRole('textbox', { name: 'Note' }).last().fill('The best bit')
  await panel.getByRole('button', { name: 'Save' }).click()
  await expect(panel.getByText('The best bit')).toBeVisible()

  await player.getByRole('button', { name: 'Sleep timer' }).click()
  await player.getByRole('region', { name: 'Sleep timer' }).getByRole('button', { name: '15 minutes' }).click()
  await expect(player.getByRole('button', { name: /^Sleep in 1[45]:/ })).toBeVisible()
})

test('settings follow the book: speed and skip silence', async ({ page }) => {
  await openBook(page, 'Echo One')
  await page.getByRole('button', { name: /Listen|Resume/ }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await player.getByRole('combobox', { name: 'Speed' }).selectOption('1.5')
  await player.getByRole('button', { name: 'Close player' }).click()
  await page.reload()
  await page.getByRole('button', { name: /Listen|Resume/ }).click()
  await expect(player.getByRole('combobox', { name: 'Speed' })).toHaveValue('1.5')
  await player.getByRole('button', { name: 'Settings' }).click()
  await player.getByRole('checkbox', { name: /Skip silence/ }).check()
  await expect(player.getByRole('checkbox', { name: /Skip silence/ })).toBeChecked()
  await player.getByRole('button', { name: 'Use my usual settings' }).click()
  await expect(player.getByRole('combobox', { name: 'Speed' })).toHaveValue('1')
})

test('makes a playlist from a book page and plays it in order', async ({ page }) => {
  await openBook(page, 'Echo One')
  await page.getByText(/On 0 playlists/).click()
  await page.getByRole('textbox', { name: 'New playlist name' }).fill('Echoes')
  await page.getByRole('button', { name: 'Add to new playlist' }).click()
  await openBook(page, 'Echo Two')
  await page.getByText(/On 0 playlists/).click()
  await page.getByRole('checkbox', { name: 'Echoes' }).check()
  await page.getByRole('link', { name: 'Playlists' }).click()
  await page.getByRole('link', { name: 'Echoes' }).click()
  await expect(page.locator('.card-title')).toHaveText(['Echo One', 'Echo Two'])
  await page.getByRole('button', { name: 'Move Echo Two up' }).click()
  await expect(page.locator('.card-title')).toHaveText(['Echo Two', 'Echo One'])
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await expect(player.locator('.mp-title strong')).toHaveText('Echo Two')
  await expect(player.getByRole('button', { name: 'Up next (1)' })).toBeVisible()
})

test('edits chapters in the audio tools', async ({ page }) => {
  await openBook(page, 'Echo One')
  await page.getByText('Audio tools').click()
  await expect(page.getByRole('textbox', { name: 'Title of chapter 1' })).toHaveValue('echo-one')
  await page.getByRole('textbox', { name: 'Title of chapter 1' }).fill('Opening')
  await page.getByRole('button', { name: 'Add a chapter' }).click()
  await page.getByRole('textbox', { name: 'Start of chapter 2' }).fill('0:02')
  await page.getByRole('textbox', { name: 'Title of chapter 2' }).fill('Closing')
  await page.getByRole('button', { name: 'Save chapters' }).click()
  await expect(page.getByText('Chapters saved.')).toBeVisible()
  await page.getByRole('button', { name: /Listen|Resume/ }).click()
  const chapter = page.getByRole('region', { name: 'Now playing' }).getByRole('combobox', { name: 'Chapter' })
  await expect(chapter.locator('option')).toHaveText(['Opening', 'Closing'])
})

test('keeps a clip and plays it, and plays a sample without starting the book', async ({ page }) => {
  await openBook(page, 'The Keeper')
  await page.getByRole('button', { name: /Listen|Resume/ }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await player.getByRole('button', { name: 'Bookmarks' }).click()
  const panel = player.getByRole('region', { name: 'Bookmarks' })
  await panel.getByRole('button', { name: 'Start a clip here' }).click()
  const end = panel.getByRole('button', { name: /^End the clip at/ })
  await expect(end).toBeEnabled({ timeout: 10_000 })
  await end.click()
  const clip = panel.getByRole('button', { name: /^Play the clip from/ })
  await expect(clip).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Download the clip' })).toBeVisible()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/clip.png` })
  await clip.click()
  await expect(player.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 10_000 })

  // A book this person never plays: a sample is only offered before a book is started.
  await openBook(page, 'The Drift Net')
  const sample = page.getByRole('button', { name: 'Hear a sample' })
  await sample.click()
  await expect(page.getByRole('button', { name: 'Stop the sample' })).toBeVisible()
  await page.getByRole('button', { name: 'Stop the sample' }).click()
  await expect(sample).toBeVisible()
  await page.reload()
  await expect(sample).toBeVisible()
})

test('evens out loud and quiet, and offers a speaker the browser found', async ({ page }) => {
  // No test machine has a speaker to find, so the browser's own answer is given here.
  await page.addInitScript(() => {
    const w = window as unknown as { chain: string[]; asked: number }
    w.chain = []
    w.asked = 0
    // WebKit on Windows has no Web Audio.
    const connect = window.AudioNode?.prototype.connect
    if (connect) AudioNode.prototype.connect = function (this: AudioNode, ...to: unknown[]) {
      w.chain.push(`${this.constructor.name}>${(to[0] as object).constructor.name}`)
      return (connect as (...a: unknown[]) => AudioNode).apply(this, to)
    } as typeof connect
    const remote = Object.assign(new EventTarget(), {
      state: 'disconnected',
      watchAvailability: async (say: (yes: boolean) => void) => (say(true), 1),
      cancelWatchAvailability: async () => undefined,
      prompt: async () => {
        w.asked++
        remote.state = 'connected'
        remote.dispatchEvent(new Event('connect'))
      }
    })
    Object.defineProperty(HTMLMediaElement.prototype, 'remote', { get: () => remote })
  })
  await page.reload()
  await openBook(page, 'The Keeper')
  await page.getByRole('button', { name: /^(Listen|Resume at .*)$/ }).click()
  const player = page.getByRole('region', { name: 'Now playing' })
  await player.getByRole('button', { name: 'Settings' }).click()
  await player.getByRole('button', { name: 'Play on a speaker or TV' }).click()
  await expect(player.getByRole('button', { name: 'Playing on another device' })).toBeVisible()
  // Nothing done to the sound here reaches the other device.
  const even = player.getByRole('checkbox', { name: 'Even out loud and quiet' })
  await expect(even).toBeDisabled()
  await page.evaluate(() => {
    const remote = document.querySelector('audio')!.remote as unknown as { state: string } & EventTarget
    remote.state = 'disconnected'
    remote.dispatchEvent(new Event('disconnect'))
  })
  await even.check()
  if (!(await page.evaluate(() => 'AudioContext' in window))) return
  await expect(player.getByText(/^To play on a speaker or TV/)).toBeVisible()
  const chain = () => page.evaluate(() => (window as unknown as { chain: string[] }).chain)
  await expect.poll(chain).toEqual(expect.arrayContaining(['GainNode>AudioDestinationNode', 'DynamicsCompressorNode>GainNode', 'MediaElementAudioSourceNode>DynamicsCompressorNode']))
  await player.getByRole('button', { name: 'Use my usual settings' }).click()
  await expect(even).not.toBeChecked()
  await expect.poll(async () => (await chain()).at(-1)).toBe('MediaElementAudioSourceNode>GainNode')
})

const sounding = (page: Page) => page.evaluate(() => [...document.querySelectorAll('audio')].some((a) => a.getAttribute('src') && !a.paused))
const placeIn = (page: Page) => page.evaluate(() => [...document.querySelectorAll('audio')].find((a) => a.getAttribute('src'))?.currentTime ?? -1)

test('works the player on another device', async ({ page, browser }) => {
  await openBook(page, 'The Keeper')
  await page.getByRole('button', { name: /^(Listen|Resume at .*)$/ }).click()
  await expect.poll(() => sounding(page)).toBe(true)
  const other = await (await browser.newContext()).newPage()
  await signIn(other)
  await other.goto('/#/player')
  const there = other.getByRole('group', { name: /^The Keeper, / })
  // The pages of the tests before this one are closed, and go from the list.
  await expect(there).toHaveCount(1, { timeout: 10_000 })
  await there.getByRole('button', { name: 'Pause' }).click()
  await expect.poll(() => sounding(page)).toBe(false)
  await there.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => sounding(page)).toBe(true)
  await other.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/other-players.png` : test.info().outputPath('other-players.png') })
  // Taken over here: it stops there.
  await there.getByRole('button', { name: 'Play here instead' }).click()
  await expect.poll(() => sounding(other)).toBe(true)
  await expect.poll(() => sounding(page)).toBe(false)
  await other.context().close()
})

test('hears a book together with someone else', async ({ page, browser }) => {
  await openBook(page, 'The Keeper')
  await page.getByRole('button', { name: /^(Listen|Resume at .*)$/ }).click()
  await page.goto('/#/player')
  await page.getByRole('button', { name: 'Start listening together' }).click()
  const link = await page.getByLabel(/^Send this link/).inputValue()
  const other = await (await browser.newContext()).newPage()
  await other.goto('/')
  await other.getByLabel('Username').fill('reader')
  await other.getByLabel('Password').fill('turn the page')
  await other.getByRole('button', { name: 'Sign in' }).click()
  await expect(other.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await other.goto(link)
  await other.getByRole('button', { name: 'Join and play' }).click()
  await expect(page.getByText('Listening now: listener, reader')).toBeVisible()
  await expect.poll(() => sounding(other)).toBe(true)
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/together.png` : test.info().outputPath('together.png') })
  // Whoever pauses does it for both, whichever side it is.
  await other.getByRole('region', { name: 'Now playing' }).getByRole('button', { name: 'Pause' }).click()
  await expect.poll(() => sounding(page)).toBe(false)
  await expect.poll(async () => Math.abs((await placeIn(page)) - (await placeIn(other)))).toBeLessThan(2.5)
  await page.getByRole('button', { name: 'Play', exact: true }).first().click()
  await expect.poll(() => sounding(other)).toBe(true)
  await page.getByRole('button', { name: 'Leave' }).click()
  await expect(other.getByText('Listening now: reader')).toBeVisible()
  await other.context().close()
})
