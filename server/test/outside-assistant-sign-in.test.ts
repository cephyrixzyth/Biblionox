import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { newApiKey } from '../src/auth/index.js'
import { addWork } from '../src/library/catalog.js'
import { ApiKey, Library, OAuthClient, OAuthGrant, User } from '../src/model/index.js'
import { resetAssistantSignIn, setClientDocumentFetch } from '../src/outside/assistant-sign-in.js'
import { resetOutsideSettingsCache } from '../src/outside/settings.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

// Sign-in for assistants that can't be given an API key: the person approves in their browser.
const dir = tempDir('assistant-sign-in')
let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let server: Server
let origin = ''
let admin: Awaited<ReturnType<typeof userWithToken>>
const REDIRECT = 'http://127.0.0.1:43110/callback'
const clients: Client[] = []

const json = (auth?: Record<string, string>) => ({ 'Content-Type': 'application/json', ...auth })
const form = (values: Record<string, string>) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values).toString() })
const pkce = () => {
  const verifier = randomBytes(40).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

async function register(redirectUris = [REDIRECT], name = 'Test Assistant') {
  const res = await fetch(`${origin}/oauth/register`, { method: 'POST', headers: json(), body: JSON.stringify({ client_name: name, redirect_uris: redirectUris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }) })
  return { status: res.status, body: (await res.json()) as { client_id: string; error?: string } }
}

/** Follows the sign-in address as a browser would, as far as the question the web app shows. */
async function ask(params: Record<string, string>) {
  const res = await fetch(`${origin}/oauth/authorize?${new URLSearchParams(params)}`, { redirect: 'manual' })
  const to = res.headers.get('location') ?? ''
  return { status: res.status, to, ticket: /^\/#\/connect\/(.+)$/.exec(to)?.[1] ?? '', text: res.status === 302 ? '' : await res.text() }
}

/** The person's answer, sent by the web app; gives back where the browser goes next. */
async function answer(ticket: string, auth: Record<string, string>, body: { allow: boolean; readOnly?: boolean } = { allow: true }) {
  const res = await fetch(`${origin}/api/v2/connect`, { method: 'POST', headers: json(auth), body: JSON.stringify({ ticket, ...body }) })
  const data = (await res.json().catch(() => ({}))) as { redirect?: string; error?: string }
  return { status: res.status, error: data.error, back: data.redirect ? new URL(data.redirect) : null }
}

/** The whole dance by hand, for a client that already has an id. */
async function signIn(clientId: string, auth = admin.auth, extra: Record<string, string> = {}, redirect = REDIRECT) {
  const p = pkce()
  const asked = await ask({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: p.challenge, code_challenge_method: 'S256', state: 'xyz', resource: `${origin}/mcp`, ...extra })
  const said = await answer(asked.ticket, auth)
  const code = said.back?.searchParams.get('code') ?? ''
  const res = await fetch(`${origin}/oauth/token`, form({ grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: clientId, redirect_uri: redirect, resource: `${origin}/mcp` }))
  return { status: res.status, code, verifier: p.verifier, tokens: (await res.json()) as { access_token: string; refresh_token: string; expires_in: number; scope: string; token_type: string; error?: string } }
}

async function connect(token: string) {
  const client = new Client({ name: 'test-assistant', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  clients.push(client)
  return client
}
const mcp = (token: string) => fetch(`${origin}/mcp`, { method: 'POST', headers: json({ Authorization: `Bearer ${token}` }), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) })

beforeAll(async () => {
  sequelize = await freshDatabase()
  resetOutsideSettingsCache()
  resetAssistantSignIn()
  server = createServer(createApp(sequelize))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  admin = await userWithToken('boss')
  const libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [dir] })).get('id') as string
  await addWork(sequelize, { title: 'Quiet Harbor', contributors: [{ name: 'Ada Example', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: path.join(dir, 'quiet.epub') }] }] }] })
})
afterAll(async () => {
  setClientDocumentFetch(null)
  for (const c of clients) await c.close().catch(() => undefined)
  await new Promise((r) => server.close(r))
  await sequelize.close()
})

describe('finding out how to sign in', () => {
  it('points an assistant with no key at the sign-in, and describes it', async () => {
    const res = await fetch(`${origin}/mcp`, { method: 'POST', headers: json(), body: '{}' })
    expect(res.status).toBe(401)
    const challenge = res.headers.get('www-authenticate') ?? ''
    expect(challenge).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`)
    const resource = (await (await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>
    expect(resource).toMatchObject({ resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ['read', 'write'] })
    expect(await (await fetch(`${origin}/.well-known/oauth-protected-resource`)).json()).toEqual(resource)
    const meta = await fetch(`${origin}/.well-known/oauth-authorization-server`)
    expect(meta.headers.get('access-control-allow-origin')).toBe('*')
    expect(await meta.json()).toMatchObject({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true
    })
  })
})

describe('an assistant signing in', () => {
  it('works end to end with the protocol\'s own client library', async () => {
    // A client as an assistant would build it: it keeps what the library hands it, and "opens the
    // browser" by remembering the address.
    const kept: { client?: unknown; tokens?: unknown; verifier?: string; url?: URL } = {}
    const provider: OAuthClientProvider = {
      get redirectUrl() {
        return REDIRECT
      },
      get clientMetadata() {
        return { client_name: 'Library Test Assistant', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }
      },
      clientInformation: () => kept.client as never,
      saveClientInformation: (c) => void (kept.client = c),
      tokens: () => kept.tokens as never,
      saveTokens: (t) => void (kept.tokens = t),
      redirectToAuthorization: (url) => void (kept.url = url),
      saveCodeVerifier: (v) => void (kept.verifier = v),
      codeVerifier: () => kept.verifier!
    }
    const first = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { authProvider: provider })
    await expect(new Client({ name: 'library-test', version: '1.0.0' }).connect(first)).rejects.toBeInstanceOf(UnauthorizedError)
    expect(kept.url?.origin + kept.url!.pathname).toBe(`${origin}/oauth/authorize`)
    expect(kept.url!.searchParams.get('resource')).toBe(`${origin}/mcp`)

    // The browser: the server hands over to the web app, which shows who is asking.
    const res = await fetch(kept.url!, { redirect: 'manual' })
    const ticket = /^\/#\/connect\/(.+)$/.exec(res.headers.get('location') ?? '')?.[1] ?? ''
    const shown = (await (await fetch(`${origin}/api/v2/connect/${ticket}`, { headers: admin.auth })).json()) as Record<string, unknown>
    expect(shown).toEqual({ name: 'Library Test Assistant', site: null, sendsTo: { kind: 'computer', name: '127.0.0.1:43110' }, readOnly: false })
    const said = await answer(ticket, admin.auth)
    expect(said.back!.origin + said.back!.pathname).toBe(REDIRECT)
    expect(said.back!.searchParams.get('iss')).toBe(origin)
    await first.finishAuth(said.back!.searchParams.get('code')!)

    const client = new Client({ name: 'library-test', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { authProvider: provider }))
    clients.push(client)
    const tools = (await client.listTools()).tools.map((t) => t.name)
    expect(tools).toContain('search_library')
    expect(tools).toContain('add_to_shelf')
    const found = await client.callTool({ name: 'search_library', arguments: { query: 'harbor' } })
    expect(JSON.stringify(found.structuredContent)).toContain('Quiet Harbor')
    expect(client.getInstructions()).toContain("boss's")
  })

  it('gives a key that lasts an hour and only works at the assistants\' address', async () => {
    const { body } = await register()
    const { status, tokens } = await signIn(body.client_id)
    expect(status).toBe(200)
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'read write' })
    expect((await mcp(tokens.access_token)).status).toBe(200)
    const key = await ApiKey.findOne({ where: { prefix: tokens.access_token.split('_')[1] } })
    expect(key!.get('audience')).toBe('assistants')
    expect((key!.get('expiresAt') as Date).getTime() - Date.now()).toBeLessThanOrEqual(3_600_000)
    // The same key is no key for the rest of the server, with or without the header the server's own tools add.
    for (const address of ['/api/v2/works', '/api/v2/account', '/arr/api/v1/book', '/opds']) {
      expect((await fetch(`${origin}${address}`, { headers: { Authorization: `Bearer ${tokens.access_token}`, 'X-Api-Key': tokens.access_token } })).status, address).toBe(401)
    }
    expect((await fetch(`${origin}/api/v2/works`, { headers: { Authorization: `Bearer ${tokens.access_token}`, 'x-biblionox-inside': 'assistants guess' } })).status).toBe(401)
    expect((await fetch(`${origin}/komga/api/v1/libraries`, { headers: { 'X-API-Key': tokens.access_token } })).status).toBe(401) // leak-scan:allow
    // It isn't listed with the keys the person made, and doesn't count toward their limit.
    const keys = (await (await fetch(`${origin}/api/v2/account/api-keys`, { headers: admin.auth })).json()) as { apiKeys: unknown[] }
    expect(keys.apiKeys).toEqual([])
  })

  it('renews quietly, and ends the approval when an old renewal token comes back', async () => {
    const { body } = await register()
    const { tokens } = await signIn(body.client_id)
    const renew = (refresh_token: string) => fetch(`${origin}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token, client_id: body.client_id }))
    const second = (await (await renew(tokens.refresh_token)).json()) as typeof tokens
    expect(second.access_token).not.toBe(tokens.access_token)
    expect(second.refresh_token).not.toBe(tokens.refresh_token)
    expect((await mcp(second.access_token)).status).toBe(200)
    // Asked again straight away, because the answer was lost or two windows renewed at once: the same keys.
    expect(await (await renew(tokens.refresh_token)).json()).toEqual(second)
    // Later, a copy of the first token is being used by someone: everything from this approval stops.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
    const replay = await renew(tokens.refresh_token)
    vi.useRealTimers()
    expect(replay.status).toBe(400)
    expect(((await replay.json()) as { error: string }).error).toBe('invalid_grant')
    expect((await mcp(second.access_token)).status).toBe(401)
    expect((await renew(second.refresh_token)).status).toBe(400)
  })

  it('gives two renewals at the same moment the same keys', async () => {
    const { body } = await register()
    const { tokens } = await signIn(body.client_id)
    const renew = async (refresh_token: string) => (await fetch(`${origin}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token, client_id: body.client_id }))).json() as Promise<typeof tokens>
    const [a, b] = await Promise.all([renew(tokens.refresh_token), renew(tokens.refresh_token)])
    expect(b).toEqual(a)
    expect((await mcp(a.access_token)).status).toBe(200)
    expect((await renew(a.refresh_token)).access_token).toBeTruthy()
  })

  it('takes a read-only approval, by what the assistant asks or what the person ticks', async () => {
    const { body } = await register()
    const asked = await signIn(body.client_id, admin.auth, { scope: 'read' })
    expect(asked.tokens.scope).toBe('read')
    const tools = (await (await connect(asked.tokens.access_token)).listTools()).tools.map((t) => t.name)
    expect(tools).toContain('search_library')
    expect(tools).not.toContain('add_to_shelf')

    const p = pkce()
    const { ticket } = await ask({ response_type: 'code', client_id: body.client_id, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256' })
    const said = await answer(ticket, admin.auth, { allow: true, readOnly: true })
    const res = await fetch(`${origin}/oauth/token`, form({ grant_type: 'authorization_code', code: said.back!.searchParams.get('code')!, code_verifier: p.verifier, client_id: body.client_id }))
    expect(((await res.json()) as { scope: string }).scope).toBe('read')
  })

  it('lists connected assistants on the account page, and removing one cuts it off', async () => {
    const other = await userWithToken('reader', 'user')
    const { body } = await register([REDIRECT], 'Reader Helper')
    const { tokens } = await signIn(body.client_id, other.auth)
    const listed = (await (await fetch(`${origin}/api/v2/account/assistants`, { headers: other.auth })).json()) as { assistants: { id: string; name: string; readOnly: boolean }[] }
    expect(listed.assistants).toMatchObject([{ name: 'Reader Helper', readOnly: false }])
    const id = listed.assistants[0].id
    // Someone else can't remove it.
    expect((await fetch(`${origin}/api/v2/account/assistants/${id}`, { method: 'DELETE', headers: admin.auth })).status).toBe(404)
    expect((await mcp(tokens.access_token)).status).toBe(200)
    expect((await fetch(`${origin}/api/v2/account/assistants/${id}`, { method: 'DELETE', headers: other.auth })).status).toBe(204)
    expect((await mcp(tokens.access_token)).status).toBe(401)
    expect((await fetch(`${origin}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }))).status).toBe(400)
    expect(((await (await fetch(`${origin}/api/v2/account/assistants`, { headers: other.auth })).json()) as { assistants: unknown[] }).assistants).toEqual([])
  })

  it('ends when the assistant signs itself out, or the account is turned off', async () => {
    const { body } = await register()
    const one = await signIn(body.client_id)
    expect((await fetch(`${origin}/oauth/revoke`, form({ token: one.tokens.refresh_token }))).status).toBe(200)
    expect((await mcp(one.tokens.access_token)).status).toBe(401)
    const gone = await userWithToken('leaver', 'user')
    const two = await signIn(body.client_id, gone.auth)
    expect((await mcp(two.tokens.access_token)).status).toBe(200)
    await User.update({ disabled: true }, { where: { id: gone.id } })
    expect((await mcp(two.tokens.access_token)).status).toBe(401)
    expect((await fetch(`${origin}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: two.tokens.refresh_token }))).status).toBe(400)
    expect((await OAuthGrant.findOne({ where: { userId: gone.id } }))!.get('revokedAt')).toBeTruthy()
  })
})

describe('an assistant that names itself by an address', () => {
  const CLIENT = 'https://assistant.example/oauth/client.json'
  const document = { client_id: CLIENT, client_name: 'Example Assistant', redirect_uris: ['https://assistant.example/callback', 'http://localhost/callback'], token_endpoint_auth_method: 'none' }
  let fetched = 0
  beforeAll(() =>
    setClientDocumentFetch(async (url) => {
      fetched++
      return url === CLIENT ? new Response(JSON.stringify(document), { status: 200 }) : new Response('no', { status: 404 })
    })
  )

  it('reads its document, shows where it comes from, and signs it in without registering', async () => {
    const before = await OAuthClient.count()
    const p = pkce()
    const asked = await ask({ response_type: 'code', client_id: CLIENT, redirect_uri: 'https://assistant.example/callback', code_challenge: p.challenge, code_challenge_method: 'S256', state: 's1' })
    expect(asked.status).toBe(302)
    const shown = (await (await fetch(`${origin}/api/v2/connect/${asked.ticket}`, { headers: admin.auth })).json()) as Record<string, unknown>
    expect(shown).toMatchObject({ name: 'Example Assistant', site: 'assistant.example', sendsTo: { kind: 'site', name: 'assistant.example' } })
    const said = await answer(asked.ticket, admin.auth)
    expect(said.back!.host).toBe('assistant.example')
    expect(said.back!.searchParams.get('state')).toBe('s1')
    const res = await fetch(`${origin}/oauth/token`, form({ grant_type: 'authorization_code', code: said.back!.searchParams.get('code')!, code_verifier: p.verifier, client_id: CLIENT, redirect_uri: 'https://assistant.example/callback' }))
    expect(res.status).toBe(200)
    expect(await OAuthClient.count()).toBe(before)
    // A program on the person's own computer may listen on any port.
    expect((await signIn(CLIENT, admin.auth, {}, 'http://localhost:51234/callback')).status).toBe(200)
    // The document is read once and kept for a while.
    expect(fetched).toBe(1)
  })

  it('refuses a document that names another client, and addresses the document does not list', async () => {
    const p = pkce()
    const params = { response_type: 'code', client_id: CLIENT, code_challenge: p.challenge, code_challenge_method: 'S256' }
    const elsewhere = await ask({ ...params, redirect_uri: 'https://attacker.example/callback' })
    expect(elsewhere.status).toBe(400)
    expect(elsewhere.text).toContain('not valid')
    setClientDocumentFetch(async () => new Response(JSON.stringify({ ...document, client_id: 'https://other.example/client.json' }), { status: 200 }))
    expect((await ask({ ...params, redirect_uri: 'https://assistant.example/callback' })).status).toBe(400)
    setClientDocumentFetch(async () => new Response('<html>', { status: 200 }))
    expect((await ask({ ...params, redirect_uri: 'https://assistant.example/callback' })).status).toBe(400)
    // An address on the inside of the network is never fetched.
    setClientDocumentFetch(null)
    const inner = await ask({ ...params, client_id: 'https://printer.lan/client.json', redirect_uri: 'https://assistant.example/callback' })
    expect(inner.status).toBe(400)
  })
})

describe('what is refused', () => {
  let clientId = ''
  beforeAll(async () => {
    clientId = (await register()).body.client_id
  })

  it('needs a registered return address, a code challenge and a known scope', async () => {
    const p = pkce()
    const good = { response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256', state: 'st' }
    // Nowhere safe to send the browser: a page here, not a redirect.
    expect((await ask({ ...good, client_id: 'nobody' })).status).toBe(400)
    expect((await ask({ ...good, redirect_uri: 'http://127.0.0.1:43110/elsewhere' })).status).toBe(400)
    expect((await ask({ ...good, redirect_uri: 'https://attacker.example/callback' })).status).toBe(400)
    // Everything else goes back to the assistant as an error, with its state.
    for (const [change, error] of [
      [{ code_challenge: '' }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ scope: 'admin' }, 'invalid_scope'],
      [{ resource: 'https://elsewhere.example/mcp' }, 'invalid_target']
    ] as const) {
      const res = await ask({ ...good, ...change })
      expect(res.status, error).toBe(302)
      const back = new URL(res.to)
      expect(back.origin + back.pathname).toBe(REDIRECT)
      expect(Object.fromEntries(back.searchParams)).toMatchObject({ error, state: 'st', iss: origin })
    }
    expect((await register(['http://example.com/callback'])).status).toBe(400)
    expect((await register(['javascript:alert(1)'])).status).toBe(400)
    expect((await register([])).status).toBe(400)
  })

  it('gives a code to nobody but the client that asked, once', async () => {
    const other = (await register()).body.client_id
    const exchange = (values: Record<string, string>) => fetch(`${origin}/oauth/token`, form({ grant_type: 'authorization_code', ...values }))
    const start = async () => {
      const p = pkce()
      const { ticket } = await ask({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256' })
      return { p, code: (await answer(ticket, admin.auth)).back!.searchParams.get('code')! }
    }
    let s = await start()
    expect((await exchange({ code: s.code, code_verifier: pkce().verifier, client_id: clientId })).status).toBe(400)
    // A failed try uses the code up.
    expect((await exchange({ code: s.code, code_verifier: s.p.verifier, client_id: clientId })).status).toBe(400)
    s = await start()
    expect((await exchange({ code: s.code, code_verifier: s.p.verifier, client_id: other })).status).toBe(400)
    s = await start()
    expect((await exchange({ code: s.code, code_verifier: s.p.verifier, client_id: clientId, redirect_uri: 'http://127.0.0.1:43110/other' })).status).toBe(400)
    s = await start()
    expect((await exchange({ code: s.code, code_verifier: s.p.verifier, client_id: clientId })).status).toBe(200)
    expect((await exchange({ code: s.code, code_verifier: s.p.verifier, client_id: clientId })).status).toBe(400)
    expect((await fetch(`${origin}/oauth/token`, form({ grant_type: 'password', username: 'boss', password: 'x' }))).status).toBe(400)
  })

  it('lets only the signed-in person say yes: no API key, no kids mode, no made-up request', async () => {
    const p = pkce()
    const { ticket } = await ask({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256', state: 'st' })
    expect((await fetch(`${origin}/api/v2/connect/${ticket}`)).status).toBe(401)
    expect((await answer(ticket, {})).status).toBe(401)
    const made = newApiKey()
    await ApiKey.create({ userId: admin.id, name: 'script', prefix: made.prefix, keyHash: made.keyHash })
    expect((await answer(ticket, { Authorization: `Bearer ${made.key}` })).status).toBe(403)
    const child = await userWithToken('child', 'user')
    await User.update({ kidsMode: true }, { where: { id: child.id } })
    expect((await answer(ticket, child.auth)).status).toBe(403)
    expect((await answer('not-a-ticket', admin.auth)).status).toBe(410)
    // A sign-in token is not a request to connect.
    expect((await answer(admin.auth.Authorization.slice(7), admin.auth)).status).toBe(410)
    // Saying no sends the assistant away with nothing.
    const no = await answer(ticket, admin.auth, { allow: false })
    expect(Object.fromEntries(no.back!.searchParams)).toMatchObject({ error: 'access_denied', state: 'st', iss: origin })
    expect(no.back!.searchParams.get('code')).toBeNull()
  })

  it('is all off when an admin turns assistants off', async () => {
    const { tokens } = await signIn(clientId)
    const set = (assistants: boolean) => fetch(`${origin}/api/v2/admin/outside`, { method: 'PUT', headers: json(admin.auth), body: JSON.stringify({ assistants }) })
    await set(false)
    for (const address of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/oauth/authorize?client_id=x']) expect((await fetch(`${origin}${address}`)).status, address).toBe(404)
    expect((await register()).status).toBe(404)
    expect((await fetch(`${origin}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }))).status).toBe(404)
    expect((await mcp(tokens.access_token)).status).toBe(404)
    await set(true)
    expect((await mcp(tokens.access_token)).status).toBe(200)
  })
})
