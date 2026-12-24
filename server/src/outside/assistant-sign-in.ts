import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import express, { type Express, type NextFunction, type Request, type Response, type Router } from 'express'
import { Op } from 'sequelize'
import { publicUrl, wrap } from '../api/util.js'
import { newApiKey, readTicket, requireUser, signTicket } from '../auth/index.js'
import { clientIp } from '../auth/rate-limit.js'
import { UUID } from '../ids.js'
import { inTurn } from '../jobs/turns.js'
import { APP_NAME } from '../meta.js'
import { ApiKey, OAuthClient, OAuthGrant, User } from '../model/index.js'
import { guardedFetch } from '../net/guard.js'
import { outsideSettings } from './settings.js'

/**
 * Sign-in for AI assistants that can't be given an API key (OAuth 2.1, as the Model Context
 * Protocol asks for it). The assistant sends the person to this server in their browser; they
 * sign in the usual way and say yes or no on a page of the web app; the assistant then gets a
 * key of its own.
 *
 * What it gets is an ordinary API key with three limits: it lasts an hour (the assistant renews
 * it quietly), it works only at the assistants' address, and it ends when the person removes
 * the assistant on their account page. Everything else about it is the person's own account:
 * their libraries, age limit, hidden tags, role and kids mode.
 *
 * Assistants say who they are in one of two ways: an https address of a small document about
 * themselves (preferred), or by registering here first (older assistants). Neither proves
 * anything, which is why the page the person sees shows where the assistant will send them
 * back to, and why a key only ever goes to an address the assistant named beforehand.
 */
export const ASSISTANT_AUDIENCE = 'assistants'
const SCOPES = ['read', 'write']
const KEY_SECONDS = 3600
const CODE_MS = 5 * 60_000
const TICKET_SECONDS = 15 * 60
/** An approval nobody has used for this long is over. */
const IDLE_MS = 90 * 86_400_000
/** How long a renewal token that was just used gets the same answer again, for an answer lost on the way or two windows renewing at once. */
const SAME_ANSWER_MS = 30_000
const MAX_URL = 2000

const base = (req: Request) => publicUrl(req).replace(/\/+$/, '')
export const assistantAddress = (req: Request) => `${base(req)}/mcp`
export const resourceMetadataUrl = (req: Request) => `${base(req)}/.well-known/oauth-protected-resource/mcp`
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** An error in the shape the protocol gives: a short code and a sentence for whoever reads logs. */
class OAuthError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400
  ) {
    super(message)
  }
}

// --- Where an assistant may send the person back to ---

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const BAD_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', 'ws:', 'wss:', 'ftp:'])

/** A web address with https, a program on the person's own computer, or an app's own scheme. */
function cleanRedirect(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > MAX_URL) return null
  let u: URL
  try {
    u = new URL(value)
  } catch {
    return null
  }
  if (u.hash || u.username || u.password || BAD_SCHEMES.has(u.protocol)) return null
  if (u.protocol === 'http:' && !LOOPBACK.has(u.hostname)) return null
  return value
}

/** Programs on the person's computer listen on whichever port is free, so the port may differ. */
function sameRedirect(registered: string, asked: string) {
  if (registered === asked) return true
  try {
    const a = new URL(registered)
    const b = new URL(asked)
    if (a.protocol !== 'http:' || b.protocol !== 'http:' || !LOOPBACK.has(a.hostname) || !LOOPBACK.has(b.hostname)) return false
    a.port = ''
    b.port = ''
    return a.toString() === b.toString()
  } catch {
    return false
  }
}

// --- Who the assistant says it is ---

export interface KnownClient {
  id: string
  name: string
  redirectUris: string[]
  /** Its own web address, when it named itself by one. */
  site: string | null
}

type DocumentFetch = (url: string) => Promise<globalThis.Response>
// No redirects: the document has to live at the very address the assistant gave as its name.
const overNetwork: DocumentFetch = (url) => guardedFetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) }, { maxHops: 0 })
let fetchDocument = overNetwork
/** Tests stand in for the network. */
export function setClientDocumentFetch(fn: DocumentFetch | null) {
  fetchDocument = fn ?? overNetwork
  documents.clear()
}

const documents = new Map<string, { at: number; client: KnownClient }>()

/** Reads the document an assistant keeps about itself at the address it uses as its name. */
async function clientFromDocument(url: string): Promise<KnownClient> {
  const hit = documents.get(url)
  if (hit && Date.now() - hit.at < 3_600_000) return hit.client
  const u = new URL(url)
  if (u.protocol !== 'https:' || u.pathname === '/' || u.hash || u.username || u.password || url.length > MAX_URL) throw new OAuthError('invalid_client', 'A client address must be an https address with a path')
  let doc: Record<string, unknown>
  try {
    const res = await fetchDocument(url)
    if (res.status !== 200) throw new Error(`answered ${res.status}`)
    const text = (await res.text()).slice(0, 65_537)
    if (text.length > 65_536) throw new Error('is too large')
    doc = JSON.parse(text) as Record<string, unknown>
  } catch (err) {
    throw new OAuthError('invalid_client', `The client's document could not be read: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (!doc || typeof doc !== 'object' || doc.client_id !== url) throw new OAuthError('invalid_client', "The client's document names a different client")
  const redirectUris = (Array.isArray(doc.redirect_uris) ? doc.redirect_uris : []).map(cleanRedirect).filter((x): x is string => !!x).slice(0, 20)
  if (typeof doc.client_name !== 'string' || !doc.client_name.trim() || !redirectUris.length) throw new OAuthError('invalid_client', "The client's document needs a name and somewhere to send people back to")
  const client = { id: url, name: doc.client_name.trim().slice(0, 200), redirectUris, site: u.host }
  if (documents.size > 200) documents.delete(documents.keys().next().value!)
  documents.set(url, { at: Date.now(), client })
  return client
}

async function findClient(id: unknown): Promise<KnownClient> {
  if (typeof id !== 'string' || !id) throw new OAuthError('invalid_client', 'client_id is needed')
  if (/^https:\/\//i.test(id)) return clientFromDocument(id)
  const row = UUID.test(id) ? await OAuthClient.findByPk(id) : null
  if (!row) throw new OAuthError('invalid_client', 'Unknown client')
  return { id, name: row.get('name') as string, redirectUris: (row.get('redirectUris') as string[]) ?? [], site: null }
}

// --- Registering (older assistants) ---

const registrations = new Map<string, number[]>()

function mayRegister(req: Request) {
  const now = Date.now()
  const key = clientIp(req)
  const recent = (registrations.get(key) ?? []).filter((t) => now - t < 3_600_000)
  if (recent.length >= 20) return false
  if (registrations.size > 5000) registrations.clear()
  registrations.set(key, [...recent, now])
  return true
}

export function resetAssistantSignIn() {
  registrations.clear()
  codes.clear()
  documents.clear()
}

async function register(req: Request) {
  if (!mayRegister(req)) throw new OAuthError('temporarily_unavailable', 'Too many registrations from this address. Try again in an hour.', 429)
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
  const asked = Array.isArray(body.redirect_uris) ? body.redirect_uris : []
  const redirectUris = asked.map(cleanRedirect)
  if (!asked.length || asked.length > 20 || redirectUris.some((x) => !x)) throw new OAuthError('invalid_redirect_uri', 'Give up to 20 redirect addresses: https, or http on this computer')
  const method = body.token_endpoint_auth_method
  if (method !== undefined && method !== 'none') throw new OAuthError('invalid_client_metadata', 'Only clients without a secret can register (token_endpoint_auth_method "none")')
  const name = (typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim() : 'An assistant').slice(0, 200)
  const now = new Date()
  // Registrations nobody went on to approve are forgotten after a month.
  const stale = (await OAuthClient.findAll({ where: { createdAt: { [Op.lt]: new Date(now.getTime() - 30 * 86_400_000) } }, attributes: ['id'], limit: 200, raw: true })) as unknown as { id: string }[]
  if (stale.length) {
    const used = new Set(((await OAuthGrant.findAll({ where: { clientId: { [Op.in]: stale.map((c) => c.id) }, revokedAt: null }, attributes: ['clientId'], raw: true })) as unknown as { clientId: string }[]).map((g) => g.clientId))
    const gone = stale.map((c) => c.id).filter((id) => !used.has(id))
    if (gone.length) await OAuthClient.destroy({ where: { id: { [Op.in]: gone } } })
  }
  const row = await OAuthClient.create({ id: randomUUID(), name, redirectUris, createdAt: now })
  return {
    client_id: row.get('id'),
    client_id_issued_at: Math.floor(now.getTime() / 1000),
    client_name: name,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none'
  }
}

// --- Asking the person ---

interface Asked {
  clientId: string
  clientName: string
  site: string | null
  redirectUri: string
  challenge: string
  state: string | null
  readOnly: boolean
  /** The address of this server the assistant was told to use, so answers name the same one. */
  issuer: string
}

function scopesOf(value: unknown): { readOnly: boolean } {
  const asked = typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : []
  // offline_access only says "I'd like to stay signed in", which every assistant gets here.
  const known = asked.filter((s) => s !== 'offline_access')
  if (known.some((s) => !SCOPES.includes(s))) throw new OAuthError('invalid_scope', `The scopes here are: ${SCOPES.join(', ')}`)
  return { readOnly: known.length > 0 && !known.includes('write') }
}

/** Sends the person's browser back to the assistant with an answer. */
function backTo(redirectUri: string, issuer: string, state: string | null, values: Record<string, string>) {
  const u = new URL(redirectUri)
  for (const [k, v] of Object.entries(values)) u.searchParams.set(k, v)
  if (state !== null) u.searchParams.set('state', state)
  u.searchParams.set('iss', issuer)
  return u.toString()
}

const page = (title: string, text: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>` +
  `<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem"><h1>${title}</h1><p>${text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p></body></html>`

async function authorize(req: Request, res: Response) {
  const q = req.query as Record<string, unknown>
  const one = (v: unknown) => (typeof v === 'string' ? v : undefined)
  let client: KnownClient
  let redirectUri: string
  try {
    client = await findClient(one(q.client_id))
    const asked = one(q.redirect_uri) ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : '')
    if (!cleanRedirect(asked) || !client.redirectUris.some((r) => sameRedirect(r, asked))) throw new OAuthError('invalid_request', 'That redirect address is not one this client registered')
    redirectUri = asked
  } catch (err) {
    // Without a client and an address it named, there is nowhere safe to send the browser: say so here.
    if (!(err instanceof OAuthError)) throw err
    return void res.status(400).type('html').send(page('This sign-in link is not valid', err.message))
  }
  const issuer = base(req)
  const state = one(q.state)?.slice(0, 2000) ?? null
  try {
    if (q.response_type !== 'code') throw new OAuthError('unsupported_response_type', 'Only response_type=code is used here')
    const challenge = one(q.code_challenge) ?? ''
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(challenge) || q.code_challenge_method !== 'S256') throw new OAuthError('invalid_request', 'A code_challenge with code_challenge_method=S256 is needed')
    const resource = one(q.resource)
    if (resource !== undefined && resource.replace(/\/+$/, '').toLowerCase() !== assistantAddress(req).toLowerCase()) throw new OAuthError('invalid_target', `The only resource here is ${assistantAddress(req)}`)
    const { readOnly } = scopesOf(q.scope)
    const asked: Asked = { clientId: client.id, clientName: client.name, site: client.site, redirectUri, challenge, state, readOnly, issuer }
    const ticket = await signTicket({ purpose: 'assistant-ask', ask: asked }, TICKET_SECONDS)
    // The web app takes over: it signs the person in if need be, then shows the question.
    res.redirect(302, `/#/connect/${ticket}`)
  } catch (err) {
    if (!(err instanceof OAuthError)) throw err
    res.redirect(302, backTo(redirectUri, issuer, state, { error: err.code, error_description: err.message }))
  }
}

async function readAsk(ticket: unknown): Promise<Asked> {
  const claims = typeof ticket === 'string' ? await readTicket(ticket, 'assistant-ask') : null
  if (!claims) throw Object.assign(new Error('This request to connect has run out. Start again from the assistant.'), { status: 410 })
  return claims.ask as Asked
}

/** Where the assistant will send the person, in words short enough to read before saying yes. */
function destination(redirectUri: string) {
  const u = new URL(redirectUri)
  if (u.protocol === 'http:') return { kind: 'computer' as const, name: u.host }
  if (u.protocol === 'https:') return { kind: 'site' as const, name: u.host }
  return { kind: 'app' as const, name: u.protocol.replace(/:$/, '') }
}

// --- Codes and keys ---

interface Code {
  userId: string
  ask: Asked
  readOnly: boolean
  expires: number
}
const codes = new Map<string, Code>()

function newCode(code: Code) {
  const now = Date.now()
  for (const [k, v] of codes) if (v.expires < now) codes.delete(k)
  if (codes.size > 2000) codes.delete(codes.keys().next().value!)
  const value = randomBytes(32).toString('base64url')
  codes.set(sha(value), code)
  return value
}

const refreshToken = (grantId: string) => {
  const token = `bnr_${grantId.replace(/-/g, '')}_${randomBytes(32).toString('base64url')}`
  return { token, hash: sha(token) }
}
const REFRESH_PATTERN = /^bnr_([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})_[A-Za-z0-9_-]{40,}$/

async function endGrant(grant: OAuthGrant) {
  const now = new Date()
  await grant.update({ revokedAt: now, refreshHash: null })
  await ApiKey.update({ revokedAt: now }, { where: { grantId: grant.get('id'), revokedAt: null } })
}

/** Ends an approval of this person's, with every key it gave out. */
export async function removeAssistant(userId: string, grantId: string): Promise<boolean> {
  const grant = UUID.test(grantId) ? await OAuthGrant.findOne({ where: { id: grantId, userId, revokedAt: null } }) : null
  if (!grant) return false
  await endGrant(grant)
  return true
}

async function keysFor(grant: OAuthGrant) {
  const now = new Date()
  const made = newApiKey()
  const refresh = refreshToken(grant.get('id') as string)
  await ApiKey.destroy({ where: { grantId: grant.get('id'), expiresAt: { [Op.lt]: now } } })
  await ApiKey.create({
    userId: grant.get('userId'),
    name: grant.get('clientName'),
    prefix: made.prefix,
    keyHash: made.keyHash,
    readOnly: grant.get('readOnly'),
    expiresAt: new Date(now.getTime() + KEY_SECONDS * 1000),
    audience: ASSISTANT_AUDIENCE,
    grantId: grant.get('id'),
    createdAt: now
  })
  await grant.update({ refreshHash: refresh.hash, lastUsedAt: now })
  return { access_token: made.key, token_type: 'Bearer', expires_in: KEY_SECONDS, refresh_token: refresh.token, scope: grant.get('readOnly') ? 'read' : 'read write' }
}

/** The last renewal of each approval: the token it was asked with (as a hash) and what it was given. */
const renewed = new Map<string, { hash: string; at: number; keys: Awaited<ReturnType<typeof keysFor>> }>()

async function renew(grantId: string, refresh: string, clientId: unknown) {
  const hash = sha(refresh)
  const grant = await OAuthGrant.findByPk(grantId)
  if (!grant || grant.get('revokedAt') || !grant.get('refreshHash')) throw new OAuthError('invalid_grant', 'This sign-in has ended. Connect again.')
  const itsOwn = clientId === undefined || clientId === grant.get('clientId')
  const last = renewed.get(grantId)
  if (itsOwn && last && last.at > Date.now() - SAME_ANSWER_MS && same(last.hash, hash)) return last.keys
  if (!same(grant.get('refreshHash') as string, hash)) {
    // An old renewal token coming back means a copy got out: the whole approval ends.
    await endGrant(grant)
    throw new OAuthError('invalid_grant', 'This sign-in has ended. Connect again.')
  }
  if (!itsOwn) throw new OAuthError('invalid_grant', 'That token was given to another client')
  const user = await User.findByPk(grant.get('userId') as string)
  if (!user || user.get('disabled') || Date.now() - (grant.get('lastUsedAt') as Date).getTime() > IDLE_MS) {
    await endGrant(grant)
    throw new OAuthError('invalid_grant', 'This sign-in has ended. Connect again.')
  }
  const keys = await keysFor(grant)
  const now = Date.now()
  for (const [k, v] of renewed) if (v.at <= now - SAME_ANSWER_MS) renewed.delete(k)
  renewed.set(grantId, { hash, at: now, keys })
  return keys
}

async function token(req: Request) {
  const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  if (b.resource !== undefined && text(b.resource).replace(/\/+$/, '').toLowerCase() !== assistantAddress(req).toLowerCase()) throw new OAuthError('invalid_target', `The only resource here is ${assistantAddress(req)}`)
  if (b.grant_type === 'authorization_code') {
    const key = sha(text(b.code))
    const code = codes.get(key)
    // A code works once, whatever comes of it.
    codes.delete(key)
    if (!code || code.expires < Date.now()) throw new OAuthError('invalid_grant', 'That code is not valid any more')
    if (text(b.client_id) !== code.ask.clientId) throw new OAuthError('invalid_grant', 'That code was given to another client')
    if (b.redirect_uri !== undefined && text(b.redirect_uri) !== code.ask.redirectUri) throw new OAuthError('invalid_grant', 'The redirect address differs from the one the code was sent to')
    const verifier = text(b.code_verifier)
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !same(createHash('sha256').update(verifier).digest('base64url'), code.ask.challenge)) throw new OAuthError('invalid_grant', 'The code verifier does not match')
    const user = await User.findByPk(code.userId)
    if (!user || user.get('disabled')) throw new OAuthError('invalid_grant', 'That account is not available')
    const now = new Date()
    if (UUID.test(code.ask.clientId)) await OAuthClient.update({ lastUsedAt: now }, { where: { id: code.ask.clientId } })
    const grant = await OAuthGrant.create({ id: randomUUID(), userId: code.userId, clientId: code.ask.clientId.slice(0, 500), clientName: code.ask.clientName, readOnly: code.readOnly, createdAt: now, lastUsedAt: now })
    return keysFor(grant)
  }
  if (b.grant_type === 'refresh_token') {
    const m = REFRESH_PATTERN.exec(text(b.refresh_token))
    if (!m) throw new OAuthError('invalid_grant', 'This sign-in has ended. Connect again.')
    const grantId = m.slice(1, 6).join('-')
    return inTurn(`assistant.${grantId}`, () => renew(grantId, text(b.refresh_token), b.client_id))
  }
  throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token')
}

async function revoke(req: Request) {
  const value = String((req.body as Record<string, unknown> | undefined)?.token ?? '')
  const m = REFRESH_PATTERN.exec(value)
  if (m) {
    const grant = await OAuthGrant.findByPk(m.slice(1, 6).join('-'))
    if (grant?.get('refreshHash') && same(grant.get('refreshHash') as string, sha(value))) await endGrant(grant)
    return
  }
  const prefix = /^bnx_([0-9a-f]{12})_/.exec(value)?.[1]
  const key = prefix ? await ApiKey.findOne({ where: { prefix, keyHash: sha(value) } }) : null
  const grant = key?.get('grantId') ? await OAuthGrant.findByPk(key.get('grantId') as string) : null
  if (grant && !grant.get('revokedAt')) await endGrant(grant)
}

// --- The addresses ---

/** Any web page may read these: they carry nothing secret and take no cookies. */
function open(req: Request, res: Response, next: NextFunction) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, MCP-Protocol-Version')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  if (req.method === 'OPTIONS') return void res.status(204).end()
  next()
}

async function switchedOn(_req: Request, res: Response, next: NextFunction) {
  try {
    if (!(await outsideSettings()).assistants) return void res.status(404).json({ error: 'not_found', error_description: 'AI assistants are turned off on this server' })
    next()
  } catch (err) {
    next(err)
  }
}

const oauth = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store')
  fn(req, res).catch((err: unknown) => {
    if (err instanceof OAuthError) return void res.status(err.status).json({ error: err.code, error_description: err.message })
    next(err)
  })
}

/** The public half: what assistants and browsers reach without being signed in. */
export function mountAssistantSignIn(app: Express) {
  const resource = (req: Request, res: Response) =>
    void res.json({ resource: assistantAddress(req), authorization_servers: [base(req)], scopes_supported: SCOPES, bearer_methods_supported: ['header'], resource_name: `${APP_NAME} library` })
  app.use(['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server', '/oauth/register', '/oauth/token', '/oauth/revoke'], open, switchedOn)
  app.get('/.well-known/oauth-protected-resource', resource)
  app.get('/.well-known/oauth-protected-resource/mcp', resource)
  app.get('/.well-known/oauth-authorization-server', (req, res) => {
    const at = base(req)
    res.json({
      issuer: at,
      authorization_endpoint: `${at}/oauth/authorize`,
      token_endpoint: `${at}/oauth/token`,
      registration_endpoint: `${at}/oauth/register`,
      revocation_endpoint: `${at}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: SCOPES,
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true
    })
  })
  const body = [express.json({ limit: '100kb' }), express.urlencoded({ extended: false, limit: '100kb' })]
  app.post('/oauth/register', ...body, oauth(async (req, res) => res.status(201).json(await register(req))))
  app.post('/oauth/token', ...body, oauth(async (req, res) => res.json(await token(req))))
  app.post('/oauth/revoke', ...body, oauth(async (req, res) => {
    await revoke(req)
    res.status(200).json({})
  }))
  app.get('/oauth/authorize', switchedOn, oauth(authorize))
}

const grantJson = (g: OAuthGrant) => {
  const id = g.get('clientId') as string
  return { id: g.get('id'), name: g.get('clientName'), site: /^https:\/\//i.test(id) ? new URL(id).host : null, readOnly: g.get('readOnly'), createdAt: g.get('createdAt'), lastUsedAt: g.get('lastUsedAt') }
}

/** The signed-in half, under /api/v2: the question the web app shows, its answer, and the list on the account page. */
export function assistantSignInRouter(): Router {
  const r = express.Router()
  r.use(express.json())
  r.get(
    '/connect/:ticket',
    requireUser,
    wrap(async (req, res) => {
      const ask = await readAsk(req.params.ticket)
      res.json({ name: ask.clientName, site: ask.site, sendsTo: destination(ask.redirectUri), readOnly: ask.readOnly })
    })
  )
  r.post(
    '/connect',
    requireUser,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { ticket?: unknown; allow?: unknown; readOnly?: unknown }
      const ask = await readAsk(b.ticket)
      if (b.allow !== true) return void res.json({ redirect: backTo(ask.redirectUri, ask.issuer, ask.state, { error: 'access_denied', error_description: 'The person said no' }) })
      // Only the person, signed in themselves, can let an assistant in.
      if (req.apiKey) throw Object.assign(new Error('API keys cannot connect assistants'), { status: 403 })
      if (req.user!.get('kidsMode')) throw Object.assign(new Error('Turn off kids mode first'), { status: 403 })
      if (!(await outsideSettings()).assistants) throw Object.assign(new Error('AI assistants are turned off on this server'), { status: 404 })
      const code = newCode({ userId: req.user!.get('id') as string, ask, readOnly: ask.readOnly || b.readOnly === true, expires: Date.now() + CODE_MS })
      res.json({ redirect: backTo(ask.redirectUri, ask.issuer, ask.state, { code }) })
    })
  )
  r.get(
    '/account/assistants',
    requireUser,
    wrap(async (req, res) => {
      const rows = await OAuthGrant.findAll({ where: { userId: req.user!.get('id'), revokedAt: null, lastUsedAt: { [Op.gt]: new Date(Date.now() - IDLE_MS) } }, order: [['createdAt', 'DESC']] })
      res.json({ assistants: rows.map(grantJson) })
    })
  )
  r.delete(
    '/account/assistants/:id',
    requireUser,
    wrap(async (req, res) => {
      if (!(await removeAssistant(req.user!.get('id') as string, String(req.params.id)))) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
    })
  )
  return r
}
