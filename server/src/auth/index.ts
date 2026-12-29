import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import bcrypt from 'bcryptjs'
import type { NextFunction, Request, Response } from 'express'
import { jwtVerify, SignJWT } from 'jose'
import { Op } from 'sequelize'
import { ApiKey, AuthSession, Setting, User, type SignInMethod } from '../model/index.js'
import { getAuthConfig, resetAuthConfigCache } from './config.js'
import { proxyUser } from './proxy.js'
import { clientIp, resetRateLimits } from './rate-limit.js'

let secret: Promise<Uint8Array> | null = null

/**
 * The token signing key, created on first use and kept in the database. Requests that arrive
 * together wait for the same key: if each made one, all but the last would sign people in with
 * a key that was already replaced.
 */
export function signingKey(): Promise<Uint8Array> {
  secret ??= loadSigningKey().catch((err: unknown) => {
    secret = null
    throw err
  })
  return secret
}

async function loadSigningKey(): Promise<Uint8Array> {
  const row = await Setting.findByPk('tokenSecret')
  let value = row?.get('value') as string | undefined
  if (!value) {
    value = randomBytes(48).toString('base64')
    await Setting.upsert({ key: 'tokenSecret', value })
  }
  return new TextEncoder().encode(value)
}

/** Forgets cached keys and settings (tests use a fresh database each time). */
export function resetSigningKeyCache() {
  secret = null
  resetAuthConfigCache()
  resetRateLimits()
}

export interface SessionContext {
  method?: SignInMethod
  req?: Request
  /** A name for the app or device, when the client gives one. */
  client?: string
}

/** A short name for the app that signed in, from its User-Agent. */
export function clientName(req?: Request, given?: string): string | null {
  if (given) return given.slice(0, 200)
  const ua = req?.get('user-agent')
  if (!ua) return null
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iOS/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : null
  if (browser || os) return [browser, os].filter(Boolean).join(' on ')
  return ua.slice(0, 200)
}

/** Starts a session and returns its token. Each sign-in gets its own session. */
export async function issueToken(userId: string, ctx: SessionContext = {}): Promise<string> {
  return (await startSession(userId, ctx)).token
}

/** As issueToken, for callers that need the session too. */
export async function startSession(userId: string, ctx: SessionContext = {}): Promise<{ token: string; session: AuthSession }> {
  const days = (await getAuthConfig()).sessionDays
  const now = new Date()
  const session = await AuthSession.create({
    userId,
    method: ctx.method ?? 'password',
    client: clientName(ctx.req, ctx.client),
    ip: ctx.req ? clientIp(ctx.req).slice(0, 64) : null,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + days * 86_400_000)
  })
  const token = await new SignJWT({ sub: userId, sid: session.get('id') as string })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .sign(await signingKey())
  return { token, session }
}

/** A short-lived signed note, for steps between requests (the second sign-in step, SSO hand-off). */
export async function signTicket(claims: Record<string, unknown>, seconds: number): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + seconds)
    .sign(await signingKey())
}

export async function readTicket(ticket: string, purpose: string): Promise<Record<string, unknown> | null> {
  try {
    const { payload } = await jwtVerify(ticket, await signingKey(), { algorithms: ['HS256'] })
    return payload.purpose === purpose ? (payload as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export async function hashPassword(password: string) {
  return bcrypt.hash(password, 10)
}

// A real hash of nothing in particular, checked when there is no account or no password to check.
const NO_ACCOUNT_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy'

/**
 * Checks a password. Accounts without one (made by single sign-on or a proxy, or imported
 * without a password) never match: an admin sets them a password first. A name with no account
 * takes as long to refuse as a wrong password, so the wait doesn't tell which names exist.
 */
export async function checkPassword(user: User | null, password: string): Promise<boolean> {
  const hash = (user?.get('passwordHash') as string | null | undefined) || null
  if (!hash) {
    await bcrypt.compare(password, NO_ACCOUNT_HASH)
    return false
  }
  return bcrypt.compare(password, hash)
}

export const hasTwoFactor = (user: User) => !!user.get('totpEnabledAt')

// API keys look like bnx_<prefix>_<secret>. The prefix finds the row; only a hash of the whole key is kept.
export const API_KEY_PATTERN = /^bnx_([0-9a-f]{12})_[A-Za-z0-9_-]{30,}$/
export const hashApiKey = (key: string) => createHash('sha256').update(key).digest('hex')

export function newApiKey() {
  const prefix = randomBytes(6).toString('hex')
  const key = `bnx_${prefix}_${randomBytes(30).toString('base64url')}`
  return { key, prefix, keyHash: hashApiKey(key) }
}

export interface Authenticated {
  user: User
  session?: AuthSession
  apiKey?: ApiKey
}

async function fromApiKey(key: string, audience?: string): Promise<Authenticated | null> {
  const m = API_KEY_PATTERN.exec(key)
  if (!m) return null
  const row = await ApiKey.findOne({ where: { prefix: m[1] } })
  if (!row || row.get('revokedAt')) return null
  // A key made for one way in (an approved assistant's, say) is no key anywhere else.
  if (row.get('audience') && row.get('audience') !== audience) return null
  const want = Buffer.from(row.get('keyHash') as string, 'hex')
  if (!timingSafeEqual(want, Buffer.from(hashApiKey(key), 'hex'))) return null
  const expires = row.get('expiresAt') as Date | null
  if (expires && expires.getTime() <= Date.now()) return null
  const user = await User.findByPk(row.get('userId') as string)
  if (!user || user.get('disabled')) return null
  const last = row.get('lastUsedAt') as Date | null
  if (!last || Date.now() - last.getTime() > 60_000) await ApiKey.update({ lastUsedAt: new Date() }, { where: { id: row.get('id') } })
  return { user, apiKey: row }
}

/**
 * Finds who a bearer token or API key belongs to. Revoked, expired and disabled ones find no one.
 * `audience` names the way in that is asking, for keys that only work at one.
 */
export async function authenticateToken(token: string | undefined, audience?: string): Promise<Authenticated | null> {
  if (!token) return null
  if (token.startsWith('bnx_')) return fromApiKey(token, audience)
  let payload: { sub?: string; sid?: unknown; iat?: number; purpose?: unknown }
  try {
    payload = (await jwtVerify(token, await signingKey(), { algorithms: ['HS256'] })).payload
  } catch {
    return null
  }
  // Tickets are for one step only; tokens from before sessions existed carry no session.
  if (!payload.sub || typeof payload.sid !== 'string' || payload.purpose) return null
  const session = await AuthSession.findByPk(payload.sid)
  if (!session || session.get('revokedAt') || session.get('userId') !== payload.sub) return null
  const now = Date.now()
  if ((session.get('expiresAt') as Date).getTime() <= now) return null
  const user = await User.findByPk(payload.sub)
  if (!user || user.get('disabled')) return null
  const after = user.get('tokensValidAfter') as Date | null
  if (after && (payload.iat ?? 0) * 1000 < after.getTime() - 999) return null
  // Using a session keeps it alive. Written at most every five minutes.
  if (now - (session.get('lastSeenAt') as Date).getTime() > 5 * 60_000) {
    const days = (await getAuthConfig()).sessionDays
    const changes = { lastSeenAt: new Date(now), expiresAt: new Date(now + days * 86_400_000) }
    await AuthSession.update(changes, { where: { id: session.get('id') } })
    session.set(changes)
  }
  return { user, session }
}

export async function userFromToken(token: string | undefined): Promise<User | null> {
  return (await authenticateToken(token))?.user ?? null
}

/** Ends every session and API key of a person, or every session but one. */
export async function signOutEverywhere(userId: string, keep?: string) {
  const where = keep ? { userId, revokedAt: null, id: { [Op.ne]: keep } } : { userId, revokedAt: null }
  const [count] = await AuthSession.update({ revokedAt: new Date() }, { where })
  return count
}

// The server's own tools for assistants call its API over loopback with the assistant's key.
// This mark, new each time the server starts, tells those calls from an assistant calling the
// API itself, which a key made for the assistants' address may not do.
const INSIDE_MARK = randomBytes(24).toString('base64url')
export const INSIDE_HEADER = 'x-biblionox-inside'
export const insideCall = (audience: string) => ({ [INSIDE_HEADER]: `${audience} ${INSIDE_MARK}` })

function insideAudience(req: Request): string | undefined {
  const [audience, mark] = String(req.headers[INSIDE_HEADER] ?? '').split(' ')
  if (!audience || !mark || mark.length !== INSIDE_MARK.length || !timingSafeEqual(Buffer.from(mark), Buffer.from(INSIDE_MARK))) return undefined
  const from = req.socket.remoteAddress ?? ''
  return from === '127.0.0.1' || from === '::1' || from === '::ffff:127.0.0.1' || from === req.socket.localAddress ? audience : undefined
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: User
    authSession?: AuthSession
    apiKey?: ApiKey
  }
}

/** The token a request carries: "Authorization: Bearer", "X-Api-Key", or ?token= (for media URLs in players). */
export function requestToken(req: Request): string | undefined {
  const header = req.headers.authorization
  if (header?.startsWith('Bearer ')) return header.slice(7)
  const key = req.headers['x-api-key']
  if (typeof key === 'string' && key) return key
  return typeof req.query.token === 'string' ? req.query.token : undefined
}

/** Who sent a request: a token or API key, or a trusted reverse proxy's header. */
export async function authenticate(req: Request): Promise<Authenticated | null> {
  const token = requestToken(req)
  if (token?.startsWith('bnx_') && insideAudience(req)) return authenticateToken(token, insideAudience(req))
  // With no token, a failed proxy check (no database yet, say) is just "not signed in".
  const proxied = token ? await proxyUser(req) : await proxyUser(req).catch(() => null)
  const fromToken = await authenticateToken(token)
  // When the proxy says who is signed in, a token for someone else doesn't count.
  if (proxied && fromToken?.user.get('id') !== proxied.get('id')) return { user: proxied }
  return fromToken ?? (proxied ? { user: proxied } : null)
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export async function requireUser(req: Request, res: Response, next: NextFunction) {
  let who: Authenticated | null
  try {
    who = await authenticate(req)
  } catch (err) {
    return next(err)
  }
  if (!who) {
    // Marks this 401 as "no valid session", so apps can tell it from a wrong password and sign out.
    res.setHeader('WWW-Authenticate', 'Bearer')
    res.status(401).send('Unauthorized')
    return
  }
  if (who.apiKey?.get('readOnly') && !READ_METHODS.has(req.method)) {
    res.status(403).json({ error: 'This API key can only read' })
    return
  }
  req.user = who.user
  req.authSession = who.session
  req.apiKey = who.apiKey
  next()
}
