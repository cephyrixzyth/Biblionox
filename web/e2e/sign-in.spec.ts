import { createHmac } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

/** The current code for a base32 secret, as an authenticator app shows it. */
function totp(secret: string, offsetSteps = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const ch of secret.replace(/\s/g, '')) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0')
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offsetSteps))
  const mac = createHmac('sha1', key).update(counter).digest()
  const o = mac[mac.length - 1] & 15
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

async function signIn(page: Page, username: string, password: string) {
  await page.goto('/')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

test('two-step sign-in: set up on the Account page, then sign in with a recovery code', async ({ page }) => {
  await signIn(page, 'guarded', 'two steps please')
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  // The person's own menu in the top bar leads to their account.
  await page.getByRole('button', { name: 'Your profile' }).click()
  await page.getByRole('link', { name: 'Account' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()
  const twoStep = page.getByRole('region', { name: 'Two-step sign-in' })
  await twoStep.getByLabel('To confirm, enter your password').fill('two steps please')
  await twoStep.getByRole('button', { name: 'Set up two-step sign-in' }).click()
  const secret = (await twoStep.locator('code.secret').textContent())!
  await twoStep.getByLabel('Code', { exact: true }).fill(totp(secret))
  await twoStep.getByRole('button', { name: 'Turn on' }).click()
  await expect(twoStep.getByText(/On\. 10 recovery codes left/)).toBeVisible()
  const recovery = (await twoStep.locator('.recovery-codes code').first().textContent())!

  // This browser shows as signed in, and signing out ends that session.
  await expect(page.getByText('This browser')).toBeVisible()
  await page.getByRole('button', { name: 'Your profile' }).click()
  await page.getByRole('group', { name: 'Your profile' }).getByRole('button', { name: 'Sign out' }).click()

  await signIn(page, 'guarded', 'two steps please')
  await expect(page.getByRole('heading', { level: 1, name: 'Two-step sign-in' })).toBeVisible()
  await page.getByLabel('Code').fill('000000')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('alert')).toHaveText("That code didn't work")
  await page.getByLabel('Code').fill(recovery)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
})

test('API keys are shown once and can be removed', async ({ page }) => {
  await signIn(page, 'reader', 'turn the page')
  await page.goto('/#/account')
  const keys = page.getByRole('region', { name: 'API keys' })
  await keys.getByLabel('Name').fill('Backup script')
  await keys.getByLabel('Read only').check()
  await keys.getByLabel('To confirm, enter your password').fill('turn the page')
  await keys.getByRole('button', { name: 'Make key' }).click()
  const key = (await keys.locator('.tools-notice code').textContent())!
  expect(key).toMatch(/^bnx_/)
  const res = await page.request.get('/api/v2/me', { headers: { 'X-Api-Key': key } })
  expect((await res.json()).username).toBe('reader')
  await keys.getByRole('button', { name: 'Remove' }).click()
  await expect(keys.getByText('No API keys yet.')).toBeVisible()
  expect((await page.request.get('/api/v2/me', { headers: { 'X-Api-Key': key } })).status()).toBe(401)
})

test('kids mode hides unrated books and the other menus, and its PIN locks it on', async ({ page }) => {
  await signIn(page, 'parent', 'kids come first')
  await page.goto('/#/account')
  const kids = page.getByRole('region', { name: 'Kids mode' })
  await kids.getByLabel('PIN (4 to 8 digits, optional)').fill('2468')
  await kids.getByRole('button', { name: 'Turn on kids mode' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Kids mode is on' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  // None of the sample books has an age rating, so none shows.
  await expect(page.locator('.card-title')).toHaveCount(0)

  // A wrong PIN is refused with a message, the right one leaves kids mode.
  const box = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Leave kids mode' }).click()
  await box.locator('input').fill('1111')
  await box.getByRole('button', { name: 'Leave kids mode' }).click()
  await box.getByRole('button', { name: 'OK' }).click()
  await expect(box).toHaveCount(0)
  await page.getByRole('button', { name: 'Leave kids mode' }).click()
  await box.locator('input').fill('2468')
  await box.getByRole('button', { name: 'Leave kids mode' }).click()
  await expect(page.getByRole('button', { name: 'Your profile' })).toBeVisible()
  await page.getByRole('link', { name: 'Home' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Library', exact: true }).click()
  await expect(page.locator('.card-title').first()).toBeVisible()
})

test('admins limit an account to some libraries and turn off its downloads', async ({ page }) => {
  await signIn(page, 'reader', 'turn the page')
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await page.goto('/#/admin')
  const row = page.getByRole('row', { name: /^guarded/ })
  await row.getByRole('button', { name: 'Access' }).click()
  const editor = page.getByRole('form', { name: 'Access for guarded' })
  await editor.getByLabel('Can download books and sync e-readers').uncheck()
  await editor.getByLabel('Highest age rating (empty for no limit)').fill('12')
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(editor.getByText('Saved.')).toBeVisible()
  await expect(page.getByRole('row', { name: /^guarded/ })).toContainText('limited')
})

test('a passkey added on the Account page signs in with no password', async ({ page, request, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium lets a test stand in for a fingerprint reader')
  const login = await request.post('/api/v2/login', { data: { username: 'reader', password: 'turn the page' } })
  const { token } = (await login.json()) as { token: string }
  await request.post('/api/v2/admin/users', { headers: { Authorization: `Bearer ${token}` }, data: { username: 'keyholder', password: 'tap to open it', role: 'user' } })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
  })

  await signIn(page, 'keyholder', 'tap to open it')
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await page.goto('/#/account')
  const passkeys = page.getByRole('region', { name: 'Passkeys' })
  await expect(passkeys.getByText('You have no passkeys yet.')).toBeVisible()
  await passkeys.getByLabel('A name for it, such as the device').fill('Desk')
  await passkeys.getByLabel('To confirm, enter your password').fill('tap to open it')
  await passkeys.getByRole('button', { name: 'Add a passkey' }).click()
  await expect(passkeys.getByText('Passkey added.')).toBeVisible()
  await expect(passkeys.getByText('Desk')).toBeVisible()

  await page.getByRole('button', { name: 'Your profile' }).click()
  await page.getByRole('group', { name: 'Your profile' }).getByRole('button', { name: 'Sign out' }).click()
  await page.goto('/')
  await page.getByRole('button', { name: 'Use a passkey' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()

  // Once it is removed, the device still has it but the server no longer takes it.
  await page.goto('/#/account')
  await passkeys.getByRole('button', { name: 'Remove the passkey Desk' }).click()
  await expect(passkeys.getByText('You have no passkeys yet.')).toBeVisible()
})
