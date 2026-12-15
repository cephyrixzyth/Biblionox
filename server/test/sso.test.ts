import { createHash } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword } from '../src/auth/index.js'
import { User, UserIdentity } from '../src/model/index.js'
import { freshDatabase } from './helpers.js'

// A small OpenID Connect provider standing in for a real one: discovery, keys, and a token
// endpoint that checks PKCE and signs ID tokens.
const keys = await generateKeyPair('RS256')
const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
const provider = express()
provider.use(express.urlencoded({ extended: false }))
let issuer = ''
const grants = new Map<string, { claims: Record<string, unknown>; challenge: string; redirect: string }>()
provider.get('/.well-known/openid-configuration', (_req, res) => {
  res.json({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
    response_types_supported: ['code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post']
  })
})
provider.get('/jwks', (_req, res) => res.json({ keys: [jwk] }))
provider.post('/token', async (req, res) => {
  const g = grants.get(req.body.code)
  grants.delete(req.body.code)
  const verifier = String(req.body.code_verifier ?? '')
  if (!g || createHash('sha256').update(verifier).digest('base64url') !== g.challenge || req.body.redirect_uri !== g.redirect) {
    return void res.status(400).json({ error: 'invalid_grant' })
  }
  const idToken = await new SignJWT(g.claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(issuer)
    .setAudience('biblionox')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(keys.privateKey)
  res.json({ access_token: 'at', token_type: 'Bearer', expires_in: 300, id_token: idToken })
})
const server = provider.listen(0, '127.0.0.1')
await new Promise((r) => server.once('listening', r))
issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

// supertest gives each request its own port, so the server's address comes from PUBLIC_URL.
process.env.PUBLIC_URL = 'http://bnx.test'
const sequelize = await freshDatabase()
const app = createApp(sequelize)
let admin = ''

/** Signs in at the provider as someone with these claims, and follows the redirects back. */
async function signOn(claims: Record<string, unknown>, opts: { link?: string; returnTo?: string } = {}) {
  const start = request(app).post('/api/v2/auth/oidc/start')
  if (opts.link) start.set('Authorization', `Bearer ${opts.link}`)
  const started = await start.send({ ...(opts.link ? { link: true } : {}), returnTo: opts.returnTo })
  expect(started.status).toBe(200)
  const url = new URL(started.body.url)
  expect(url.origin + url.pathname).toBe(`${issuer}/authorize`)
  expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  const code = `c${Math.random()}`
  grants.set(code, {
    claims: { ...claims, nonce: url.searchParams.get('nonce') },
    challenge: url.searchParams.get('code_challenge')!,
    redirect: url.searchParams.get('redirect_uri')!
  })
  const back = new URL(url.searchParams.get('redirect_uri')!)
  const answer = await request(app).get(`${back.pathname}?code=${encodeURIComponent(code)}&state=${url.searchParams.get('state')}`)
  return Object.assign(answer, { proof: started.body.proof as string | undefined })
}

beforeAll(async () => {
  await User.create({ username: 'root', passwordHash: await hashPassword('admin password'), role: 'admin' })
  admin = (await request(app).post('/api/v2/login').send({ username: 'root', password: 'admin password' })).body.token
  const saved = await request(app)
    .put('/api/v2/admin/auth')
    .set('Authorization', `Bearer ${admin}`)
    .send({ oidc: { enabled: true, issuer, clientId: 'biblionox', clientSecret: 'shh', roleGroups: { admin: 'library-admins', user: 'readers' } } })
  expect(saved.status).toBe(200)
  expect(saved.body.oidc.clientSecret).toBe('••••••••')
  expect(saved.body.callbackUrl).toMatch(/\/api\/v2\/auth\/oidc\/callback$/)
})
afterAll(async () => {
  delete process.env.PUBLIC_URL
  server.close()
  await sequelize.close()
})

describe('single sign-on', () => {
  it('offers the button and signs a new person in with a role from their groups', async () => {
    expect((await request(app).get('/api/v2/auth/methods')).body.sso).toEqual({ label: 'Sign in with single sign-on' })
    const back = await signOn({ sub: 'u-1', preferred_username: 'lin', groups: ['readers'] })
    expect(back.status).toBe(303)
    const to = new URL(back.headers.location, 'http://x')
    expect(to.pathname).toBe('/')
    const code = to.searchParams.get('sso')!
    expect(code).toBeTruthy()
    const done = await request(app).post('/api/v2/auth/oidc/finish').send({ code })
    expect(done.status).toBe(200)
    expect(done.body.user).toMatchObject({ username: 'lin', role: 'user' })
    // The hand-off code works once.
    expect((await request(app).post('/api/v2/auth/oidc/finish').send({ code })).status).toBe(401)
    const me = await request(app).get('/api/v2/account/sessions').set('Authorization', `Bearer ${done.body.token}`)
    expect(me.body.sessions[0].method).toBe('sso')
  })

  it('updates the role from the groups on each sign-in, and never takes over an account by name', async () => {
    const back = await signOn({ sub: 'u-1', preferred_username: 'lin', groups: ['readers', 'library-admins'] })
    const done = await request(app).post('/api/v2/auth/oidc/finish').send({ code: new URL(back.headers.location, 'http://x').searchParams.get('sso') })
    expect(done.body.user.role).toBe('admin')
    const taken = await signOn({ sub: 'u-2', preferred_username: 'root', groups: ['readers'] })
    const user = await request(app).post('/api/v2/auth/oidc/finish').send({ code: new URL(taken.headers.location, 'http://x').searchParams.get('sso') })
    expect(user.body.user.username).toBe('root-2')
    expect(user.body.user.role).toBe('user')
  })

  it('turns away people outside the groups when asked to, and answers that check out', async () => {
    await request(app).put('/api/v2/admin/auth').set('Authorization', `Bearer ${admin}`).send({ oidc: { requireGroup: true } }).expect(200)
    const back = await signOn({ sub: 'u-3', preferred_username: 'eve', groups: ['strangers'] })
    expect(new URL(back.headers.location, 'http://x').searchParams.get('ssoError')).toMatch(/isn't in a group/)
    expect(await User.findOne({ where: { username: 'eve' } })).toBeNull()
    // A replayed or made-up state goes nowhere.
    const forged = await request(app).get('/api/v2/auth/oidc/callback?code=x&state=nope')
    expect(new URL(forged.headers.location, 'http://x').searchParams.get('ssoError')).toMatch(/took too long/)
    // A token signed for another nonce fails the checks.
    const started = await request(app).post('/api/v2/auth/oidc/start').send({})
    const url = new URL(started.body.url)
    grants.set('wrong-nonce', { claims: { sub: 'u-1', nonce: 'other', groups: ['readers'] }, challenge: url.searchParams.get('code_challenge')!, redirect: url.searchParams.get('redirect_uri')! })
    const bad = await request(app).get(`/api/v2/auth/oidc/callback?code=wrong-nonce&state=${url.searchParams.get('state')}`)
    expect(new URL(bad.headers.location, 'http://x').searchParams.get('ssoError')).toMatch(/didn't check out/)
  })

  it('sends the phone app back to its own address, with a code only that app can use', async () => {
    const claims = { sub: 'u-1', preferred_username: 'lin', groups: ['readers'] }
    const codeOf = (r: { headers: Record<string, string> }) => new URL(r.headers.location).searchParams.get('sso')
    const back = await signOn(claims, { returnTo: 'biblionox://sign-in' })
    expect(back.headers.location).toMatch(/^biblionox:\/\/sign-in\?sso=/)
    expect(back.proof).toBeTruthy()
    // The proof is never in an address another app could be handed.
    expect(back.headers.location).not.toContain(back.proof)
    const done = await request(app).post('/api/v2/auth/oidc/finish').send({ code: codeOf(back), proof: back.proof, client: 'Biblionox for Android' })
    expect(done.status).toBe(200)
    expect(done.body.user.username).toBe('lin')

    for (const proof of [undefined, 'wrong', 'x'.repeat(32)]) {
      const stolen = await signOn(claims, { returnTo: 'biblionox://sign-in' })
      expect((await request(app).post('/api/v2/auth/oidc/finish').send({ code: codeOf(stolen), proof })).status).toBe(401)
      // Guessing uses the code up.
      expect((await request(app).post('/api/v2/auth/oidc/finish').send({ code: codeOf(stolen), proof: stolen.proof })).status).toBe(401)
    }
    // The web app needs none, and other addresses are refused.
    expect((await signOn(claims)).proof).toBeUndefined()
    expect((await request(app).post('/api/v2/auth/oidc/start').send({ returnTo: 'https://elsewhere.example/' })).status).toBeGreaterThanOrEqual(400)
  })

  it('links a provider account to someone already signed in', async () => {
    const back = await signOn({ sub: 'root-at-idp', groups: ['library-admins'] }, { link: admin })
    expect(back.headers.location).toBe('/?ssoLinked=1#/account')
    const rootId = (await User.findOne({ where: { username: 'root' } }))!.get('id')
    expect(await UserIdentity.count({ where: { userId: rootId } })).toBe(1)
    const again = await signOn({ sub: 'root-at-idp', groups: ['library-admins'] })
    const done = await request(app).post('/api/v2/auth/oidc/finish').send({ code: new URL(again.headers.location, 'http://x').searchParams.get('sso') })
    expect(done.body.user.username).toBe('root')
  })
})
