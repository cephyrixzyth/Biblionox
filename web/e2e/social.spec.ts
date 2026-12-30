import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

// Two accounts of their own, so what they share doesn't show up in other specs.
const PAL = { username: 'pal', password: 'reads a lot here' }
const FRIEND = { username: 'friend', password: 'reads along too' }

async function tokenFor(request: APIRequestContext, who: { username: string; password: string }) {
  const login = await request.post('/api/v2/login', { data: who })
  return ((await login.json()) as { token: string }).token
}

test.beforeAll(async ({ request }) => {
  const admin = await tokenFor(request, { username: 'reader', password: 'turn the page' })
  for (const who of [PAL, FRIEND]) await request.post('/api/v2/admin/users', { headers: { Authorization: `Bearer ${admin}` }, data: { ...who, role: 'user' } })
})

async function signIn(page: Page, who: { username: string; password: string }) {
  await page.goto('/')
  await page.getByLabel('Username').fill(who.username)
  await page.getByLabel('Password').fill(who.password)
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

test('shares a review, recommends the book and starts reading it together', async ({ page }) => {
  await signIn(page, PAL)
  await page.goto('/#/community')
  await expect(page.getByRole('heading', { level: 1, name: 'Community' })).toBeVisible()
  const share = page.getByLabel('Share my reading with people on this server')
  await expect(share).not.toBeChecked()
  await share.click()
  await expect(share).toBeChecked()

  await openBook(page, 'Tides')
  await page.getByLabel('Your review or notes').fill('Salt and ink.')
  await page.getByRole('button', { name: 'Save review' }).click()
  await expect(page.locator('.journal').getByRole('status')).toHaveText('Saved')

  await page.getByRole('button', { name: 'Recommend', exact: true }).click()
  const recommend = page.getByRole('form', { name: 'Recommend this book' })
  await recommend.getByLabel('friend').check()
  await recommend.getByLabel('A note (optional)').fill('Made me think of you.')
  await recommend.getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.book-social').getByRole('status')).toHaveText('Recommended.')

  await page.getByRole('button', { name: 'Read together' }).click()
  const together = page.getByRole('form', { name: 'Read this book together' })
  await together.getByLabel('friend').check()
  await together.getByLabel('A name for it (optional)').fill('Harbour club')
  await together.getByRole('button', { name: 'Start' }).click()
  await expect(page.locator('.book-social').getByRole('status')).toContainText('Started')

  await page.goto('/#/community')
  await page.getByRole('tab', { name: 'Reading together' }).click()
  const group = page.getByRole('listitem', { name: 'Harbour club' })
  await group.getByRole('button', { name: /Open/ }).click()
  await group.getByLabel('Your note').fill('What a first page.')
  await group.getByRole('button', { name: /Add a note at/ }).click()
  await expect(group.getByText('What a first page.')).toBeVisible()
})

test("sees the other person's activity, recommendation and invitation", async ({ page }) => {
  await signIn(page, FRIEND)
  await page.goto('/#/community')
  const feed = page.getByRole('region', { name: 'Activity' })
  await expect(feed.getByText('pal reviewed')).toBeVisible()
  await expect(feed.getByText('Salt and ink.')).toBeVisible()

  await page.getByRole('tab', { name: 'Recommended' }).click()
  const recs = page.getByRole('region', { name: 'Recommended' })
  await expect(recs.getByText('From pal')).toBeVisible()
  await expect(recs.getByText('Made me think of you.')).toBeVisible()
  await recs.getByRole('button', { name: 'Put away' }).click()
  await expect(recs.getByText('Nobody has recommended a book to you yet')).toBeVisible()

  await page.getByRole('tab', { name: 'Reading together' }).click()
  const group = page.getByRole('listitem', { name: 'Harbour club' })
  await expect(group.getByText("You're invited")).toBeVisible()
  await group.getByRole('button', { name: 'Join' }).click()
  await group.getByRole('button', { name: /Open/ }).click()
  // Written at the very start of the book, so it is open to someone who hasn't begun.
  await expect(group.getByText('What a first page.')).toBeVisible()
})

test('likes and comments on activity, and follows the person', async ({ page }) => {
  await signIn(page, FRIEND)
  await page.goto('/#/community')
  const feed = page.getByRole('region', { name: 'Activity' })
  const line = feed.getByRole('listitem').filter({ hasText: 'pal reviewed' })
  await line.getByRole('button', { name: 'Like', exact: true }).click()
  await expect(line.getByRole('button', { name: 'Liked' })).toHaveAttribute('aria-pressed', 'true')
  await expect(line.getByText('1 like', { exact: true })).toBeVisible()

  await line.getByRole('button', { name: 'Comment', exact: true }).click()
  await expect(line.getByText('No comments yet.')).toBeVisible()
  await line.getByLabel('Add a comment').fill('Now I want to read it.')
  await line.getByRole('button', { name: 'Post' }).click()
  await expect(line.getByText('Now I want to read it.')).toBeVisible()
  await line.getByRole('button', { name: 'Edit' }).click()
  await line.getByLabel('Change your comment').fill('Now I have to read it.')
  await line.getByRole('button', { name: 'Save' }).click()
  await expect(line.getByText('Now I have to read it.')).toBeVisible()
  await expect(line.getByText('edited')).toBeVisible()
  await expect(line.getByRole('button', { name: '1 comment' })).toBeVisible()

  // Nobody followed yet, so the narrowed list is empty until pal is followed.
  await feed.getByRole('button', { name: 'People I follow' }).click()
  await expect(feed.getByText('Nothing yet from the people you follow')).toBeVisible()
  await page.getByRole('tab', { name: 'People' }).click()
  const people = page.getByRole('region', { name: 'People' })
  await people.getByRole('button', { name: 'Follow pal' }).click()
  await expect(people.getByRole('button', { name: 'Unfollow pal' })).toBeVisible()
  await page.getByRole('tab', { name: 'Activity' }).click()
  await page.getByRole('region', { name: 'Activity' }).getByRole('button', { name: 'People I follow' }).click()
  await expect(page.getByRole('region', { name: 'Activity' }).getByText('pal reviewed')).toBeVisible()
})

test('the person whose activity it is sees the like, the comment and the follower', async ({ page }) => {
  await signIn(page, PAL)
  await page.goto('/#/community')
  const line = page.getByRole('region', { name: 'Activity' }).getByRole('listitem').filter({ hasText: 'You reviewed' })
  await expect(line.getByText('Liked by friend')).toBeVisible()
  await line.getByRole('button', { name: '1 comment' }).click()
  await expect(line.getByText('friend said')).toBeVisible()
  await line.getByRole('button', { name: 'Reply to friend' }).click()
  await line.getByLabel('Your answer to friend').fill('You should.')
  await line.getByRole('button', { name: 'Post' }).click()
  await expect(line.getByText('You answered friend')).toBeVisible()
  await expect(line.getByRole('button', { name: '2 comments' })).toBeVisible()
  await line.getByRole('button', { name: 'Remove' }).first().click()
  await expect(line.getByText('You said')).toBeVisible()
  await line.getByRole('button', { name: 'Remove' }).click()
  await expect(line.getByText('No comments yet.')).toBeVisible()
  await page.getByRole('tab', { name: 'People' }).click()
  await expect(page.getByRole('region', { name: 'People' }).getByRole('listitem').filter({ hasText: 'friend' }).getByText('Follows you')).toBeVisible()
})

test('lists achievements with what is earned and what comes next', async ({ page }) => {
  await signIn(page, PAL)
  await page.goto('/#/achievements')
  await expect(page.getByRole('heading', { level: 1, name: 'Achievements' })).toBeVisible()
  const earned = page.getByRole('region', { name: 'Earned' })
  await expect(earned.getByText('First review written')).toBeVisible()
  await expect(earned.getByText('Recommended a book to someone')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Still to earn' }).getByText('First book finished')).toBeVisible()
})

test('a book page shows other books by the same author', async ({ page }) => {
  await signIn(page, PAL)
  await openBook(page, 'The Lantern')
  const similar = page.locator('.similar-books')
  await expect(similar.locator('.card-title').first()).toBeVisible()
  await expect(similar.getByText('Ada Example').first()).toBeVisible()
  await expect(similar.locator('.card-title', { hasText: 'The Lantern' })).toHaveCount(0)
})

test('plans a meeting, votes on the next book and starts it with everyone', async ({ page }) => {
  await signIn(page, PAL)
  await page.goto('/#/community')
  await page.getByRole('tab', { name: 'Reading together' }).click()
  const group = page.getByRole('listitem', { name: 'Harbour club' })
  await group.getByRole('button', { name: /Open/ }).click()
  await group.getByRole('button', { name: 'Plan the next meeting' }).click()
  await group.getByLabel('Where').fill('The kitchen table')
  await group.getByLabel('Read up to (%)').fill('40')
  await group.getByRole('button', { name: 'Save' }).click()
  await expect(group.getByText(/The kitchen table · Read up to 40% by then/)).toBeVisible()
  await group.getByLabel('Suggest a book').fill('mooring')
  await group.getByRole('button', { name: 'Suggest Mooring Notes' }).click()
  await expect(group.getByText('1 vote: pal')).toBeVisible()
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/club.png`, fullPage: true })
  await group.getByRole('button', { name: 'Read Mooring Notes next' }).click()
  await group.getByRole('button', { name: 'Start it and invite everyone' }).click()
  await expect(page.locator('.social-item').filter({ has: page.getByRole('link', { name: /Mooring Notes/ }) })).toBeVisible()
})

/** Opens the book for reading and the list of highlights beside it. */
async function readWithHighlights(page: Page) {
  await openBook(page, 'The Drift Net')
  await page.getByRole('link', { name: /^(Read|Resume at \d+%)$/ }).click()
  await expect(page.locator('.reader-status')).toContainText('Part')
  await page.getByRole('button', { name: 'Highlights' }).click()
}

test('shows the passages someone chose to share, without their notes', async ({ page, browser }) => {
  await signIn(page, PAL)
  await page.goto('/#/community')
  const share = page.getByLabel('Let them see the passages I highlight')
  await expect(share).not.toBeChecked()
  await share.click()
  await expect(share).toBeChecked()
  await readWithHighlights(page)
  // The words themselves, as a drag over them selects.
  for (const frame of page.frames().slice(1)) {
    await frame.evaluate(() => {
      const words = document.querySelector('h1')?.firstChild
      if (words) getSelection()!.setBaseAndExtent(words, 0, words, words.textContent!.length)
    })
  }
  await page.getByRole('button', { name: 'Highlight selection', exact: true }).click()
  await expect(page.locator('.note')).toHaveCount(1)

  const other = await browser.newContext()
  const theirs = await other.newPage()
  await signIn(theirs, FRIEND)
  await readWithHighlights(theirs)
  await expect(theirs.locator('.note')).toHaveCount(0)
  await theirs.getByLabel('Show passages others marked').check()
  await expect(theirs.locator('.note')).toHaveCount(1)
  await expect(theirs.getByText('Marked by pal')).toBeVisible()
  // Drawn on the page too, as a line under the words.
  const lines = () => theirs.evaluate(() => {
    const view = document.querySelector('foliate-view') as unknown as { renderer: { getContents(): { overlayer?: { element: Element } }[] } }
    return view.renderer.getContents().reduce((n, c) => n + (c.overlayer?.element.querySelectorAll('g[fill="#8a8a8a"] rect').length ?? 0), 0)
  })
  await expect.poll(lines).toBe(1)
  await theirs.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/others.png` : test.info().outputPath('others.png') })
  await theirs.getByLabel('Show passages others marked').uncheck()
  await expect.poll(lines).toBe(0)
  await theirs.getByLabel('Show passages others marked').check()
  await theirs.locator('.note').getByRole('button').click()
  await expect(theirs.locator('.reader-status')).toContainText('Part')
  await other.close()
})
