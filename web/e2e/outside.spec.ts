import { expect, test } from '@playwright/test'

// Apps made for other servers sign in with the same account, and an admin can shut each way in.
const basic = { Authorization: 'Basic ' + Buffer.from('reader:turn the page').toString('base64') }
const COMICS = '/komga/api/v1/series' // leak-scan:allow

test('an admin turns the comic app address off and on again', async ({ page, request }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()

  const before = await request.get(COMICS, { headers: basic })
  expect(before.status()).toBe(200)
  expect(((await before.json()) as { content: { name: string }[] }).content.length).toBeGreaterThan(0)
  expect((await request.get(COMICS)).status()).toBe(401)

  await page.goto('/#/admin')
  const section = page.getByRole('region', { name: 'Other apps and AI assistants' })
  await expect(section.getByText(/\/mcp$/)).toBeVisible()
  const comics = section.getByLabel('Comic reader apps')
  await expect(comics).toBeChecked()
  await comics.uncheck()
  await expect(section.getByRole('status')).toHaveText('Saved.')
  expect((await request.get(COMICS, { headers: basic })).status()).toBe(404)

  await section.getByLabel('Comic reader apps').check()
  await expect(section.getByRole('status')).toHaveText('Saved.')
  expect((await request.get(COMICS, { headers: basic })).status()).toBe(200)
})

test('an AI assistant is let in from the sign-in page, read only, and removed again', async ({ page, request, baseURL }) => {
  const { createHash, randomBytes } = await import('node:crypto')
  const callback = 'http://127.0.0.1:45871/callback'
  // The assistant: registers itself and sends the person's browser to the server.
  const client = (await (await request.post('/oauth/register', { data: { client_name: 'Desk Assistant', redirect_uris: [callback] } })).json()) as { client_id: string }
  const verifier = randomBytes(40).toString('base64url')
  const ask = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: callback, state: 'from-the-assistant', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })
  // Nothing listens at the assistant's address in this test; what would reach it is kept instead.
  let back: URL | null = null
  await page.route('http://127.0.0.1:45871/**', (route) => {
    back = new URL(route.request().url())
    return route.fulfill({ contentType: 'text/html', body: '<h1>Back in the assistant</h1>' })
  })

  // Not signed in yet: the usual sign-in comes first, then the question.
  await page.goto(`/oauth/authorize?${ask}`)
  await page.getByLabel('Username').fill('reader')
  await page.getByLabel('Password').fill('turn the page')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Connect an AI assistant' })).toBeVisible()
  await expect(page.getByText('Desk Assistant')).toBeVisible()
  await expect(page.getByText('a program on this computer (127.0.0.1:45871)')).toBeVisible()
  await page.getByLabel(/Read only/).check()
  await page.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Back in the assistant' })).toBeVisible()
  expect(back!.searchParams.get('state')).toBe('from-the-assistant')
  expect(back!.searchParams.get('iss')).toBe(baseURL)

  // The assistant swaps the code for its key and uses it.
  const tokens = (await (await request.post('/oauth/token', { form: { grant_type: 'authorization_code', code: back!.searchParams.get('code')!, code_verifier: verifier, client_id: client.client_id, redirect_uri: callback } })).json()) as { access_token: string; scope: string }
  expect(tokens.scope).toBe('read')
  const call = () => request.post('/mcp', { headers: { Authorization: `Bearer ${tokens.access_token}` }, data: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tools = ((await (await call()).json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
  expect(tools).toContain('search_library')
  expect(tools).not.toContain('add_to_shelf')

  // The person sees it on their Account page and removes it.
  await page.goto('/#/account')
  const section = page.getByRole('region', { name: 'Connected AI assistants' })
  await expect(section.getByText('Desk Assistant')).toBeVisible()
  await expect(section.getByText('Read only')).toBeVisible()
  await section.getByRole('button', { name: 'Remove' }).click()
  await expect(section.getByText('No assistants connected.')).toBeVisible()
  expect((await call()).status()).toBe(401)
})
