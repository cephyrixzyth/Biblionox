import { randomBytes, timingSafeEqual } from 'node:crypto'
import * as client from 'openid-client'
import { User, UserIdentity } from '../model/index.js'
import { getAuthConfig, hasRoleGroups, oidcClientSecret, roleFromGroups, type OidcConfig } from './config.js'

// Single sign-on with any OpenID Connect provider (authorization code flow with PKCE).
//
// 1. The web app asks /auth/oidc/start for the provider's sign-in address and goes there.
// 2. The provider sends the browser back to /auth/oidc/callback, which checks the answer, finds
//    or makes the account, and sends the browser to the web app with a one-time code.
// 3. The web app swaps that code for a session at /auth/oidc/finish, so no token is ever in a URL.
//
// The phone app does the same, but comes back through a biblionox:// address, which another app on
// the phone could claim. So its start also hands out a proof that never travels in a URL, and the
// code is worth nothing without it.

export const OIDC_PROVIDER = 'oidc'
const PENDING_MS = 10 * 60_000
const HANDOFF_MS = 60_000

interface Pending {
  verifier: string
  nonce: string
  /** Set when a signed-in person is linking their account rather than signing in. */
  linkUserId?: string
  /** Where to send the browser afterwards: the web app, or the phone app's address. */
  returnTo: string
  /** Set for the phone app: what finish must be shown along with the code. */
  proof?: string
  at: number
}

const pending = new Map<string, Pending>()
const handoffs = new Map<string, { userId: string; proof?: string; at: number }>()

let discovered: { key: string; config: client.Configuration } | null = null

const isLocal = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)

/** The provider's settings, fetched once per issuer and client. */
async function providerConfig(cfg: OidcConfig): Promise<client.Configuration> {
  const key = `${cfg.issuer}|${cfg.clientId}|${cfg.clientSecret}`
  if (discovered?.key === key) return discovered.config
  const issuer = new URL(cfg.issuer)
  // Plain http only for a provider on this machine, or when the admin says so (a test lab).
  const insecure = issuer.protocol === 'http:' && (isLocal(issuer) || process.env.OIDC_ALLOW_HTTP === '1')
  if (issuer.protocol === 'http:' && !insecure) throw new Error('The sign-on provider must use https')
  const secret = await oidcClientSecret(cfg)
  const config = await client.discovery(issuer, cfg.clientId, secret || undefined, secret ? undefined : client.None(), insecure ? { execute: [client.allowInsecureRequests] } : undefined)
  discovered = { key, config }
  return config
}

export function resetOidcCache() {
  discovered = null
  pending.clear()
  handoffs.clear()
}

function sweep() {
  const now = Date.now()
  for (const [k, v] of pending) if (now - v.at > PENDING_MS) pending.delete(k)
  for (const [k, v] of handoffs) if (now - v.at > HANDOFF_MS) handoffs.delete(k)
}

export const callbackUrl = (base: string) => `${base.replace(/\/$/, '')}/api/v2/auth/oidc/callback`

/** The provider's sign-in address for this attempt, with a proof to keep when an app asked. */
export async function startSignOn(base: string, opts: { linkUserId?: string; returnTo: string; app?: boolean }): Promise<{ url: string; proof?: string }> {
  const cfg = (await getAuthConfig()).oidc
  if (!cfg.enabled) throw new Error('Single sign-on is off')
  const config = await providerConfig(cfg)
  sweep()
  if (pending.size > 5000) throw new Error('Too many sign-ins in progress; try again in a few minutes')
  const verifier = client.randomPKCECodeVerifier()
  const state = client.randomState()
  const nonce = client.randomNonce()
  const proof = opts.app && !opts.linkUserId ? randomBytes(24).toString('base64url') : undefined
  pending.set(state, { verifier, nonce, linkUserId: opts.linkUserId, returnTo: opts.returnTo, proof, at: Date.now() })
  const url = client
    .buildAuthorizationUrl(config, {
      redirect_uri: callbackUrl(base),
      scope: cfg.scopes,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
      nonce
    })
    .toString()
  return { url, proof }
}

const claimText = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

function claimGroups(claims: Record<string, unknown>, name: string): string[] {
  // Nested claims such as realm_access.roles are named with dots.
  let v: unknown = claims
  for (const part of name.split('.')) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[part] : undefined
  if (Array.isArray(v)) return v.map(String)
  if (typeof v === 'string') return v.split(/[,\s]+/).filter(Boolean)
  return []
}

async function freeUsername(wanted: string): Promise<string> {
  const base = wanted.replace(/[^\w.@-]/g, '').slice(0, 90) || 'user'
  for (let i = 1; i < 1000; i++) {
    const name = i === 1 ? base : `${base}-${i}`
    if (!(await User.findOne({ where: { username: name } }))) return name
  }
  throw new Error('No free username for this account')
}

export interface SignOnResult {
  returnTo: string
  /** For a sign-in: the code the web app swaps for a session. */
  code?: string
  linked?: boolean
}

/** Handles the provider's answer. Throws a message that is safe to show. */
export async function finishCallback(base: string, currentUrl: URL): Promise<SignOnResult> {
  const cfg = (await getAuthConfig()).oidc
  if (!cfg.enabled) throw new Error('Single sign-on is off')
  const state = currentUrl.searchParams.get('state') ?? ''
  const p = pending.get(state)
  pending.delete(state)
  if (!p || Date.now() - p.at > PENDING_MS) throw new Error('This sign-in took too long or was already used. Try again.')
  if (currentUrl.searchParams.get('error')) throw Object.assign(new Error(`The provider said: ${currentUrl.searchParams.get('error_description') ?? currentUrl.searchParams.get('error')}`), { returnTo: p.returnTo })
  const config = await providerConfig(cfg)
  // The callback address as the provider knows it, whatever proxy the request came through.
  const answered = new URL(callbackUrl(base))
  answered.search = currentUrl.search
  let claims: Record<string, unknown>
  try {
    const tokens = await client.authorizationCodeGrant(config, answered, { pkceCodeVerifier: p.verifier, expectedState: state, expectedNonce: p.nonce, idTokenExpected: true })
    claims = { ...(tokens.claims() ?? {}) }
    // Some providers only put groups and names in the userinfo answer.
    if (tokens.access_token && (!claims[cfg.groupsClaim.split('.')[0]] || !claims[cfg.usernameClaim])) {
      try {
        Object.assign(claims, { ...(await client.fetchUserInfo(config, tokens.access_token, claims.sub as string)), ...claims })
      } catch {
        // Userinfo is optional.
      }
    }
  } catch (err) {
    throw Object.assign(new Error(`The sign-on provider's answer didn't check out (${(err as Error).message})`), { returnTo: p.returnTo })
  }
  const subject = claimText(claims.sub)
  if (!subject) throw Object.assign(new Error('The provider gave no account id'), { returnTo: p.returnTo })
  const email = claimText(claims.email)
  const mapped = hasRoleGroups(cfg.roleGroups) ? roleFromGroups(claimGroups(claims, cfg.groupsClaim), cfg.roleGroups) : null
  const fail = (msg: string) => Object.assign(new Error(msg), { returnTo: p.returnTo })

  let identity = await UserIdentity.findOne({ where: { provider: OIDC_PROVIDER, subject } })
  if (p.linkUserId) {
    if (identity && identity.get('userId') !== p.linkUserId) throw fail('That sign-on account is already linked to someone else')
    if (!identity) await UserIdentity.create({ userId: p.linkUserId, provider: OIDC_PROVIDER, subject, email, createdAt: new Date(), lastLoginAt: new Date() })
    return { returnTo: p.returnTo, linked: true }
  }

  if (cfg.requireGroup && hasRoleGroups(cfg.roleGroups) && !mapped) throw fail("Your account at the sign-on provider isn't in a group that may use this server")
  let user = identity ? await User.findByPk(identity.get('userId') as string) : null
  if (!user) {
    // An existing account is never taken over by name: people link it from their account page.
    if (!cfg.autoCreate) throw fail('There is no account here for you yet. Ask an admin to make one, then link it from your account page.')
    const wanted = claimText(claims[cfg.usernameClaim]) ?? email?.split('@')[0] ?? subject
    user = await User.create({ username: await freeUsername(wanted), role: mapped ?? 'user' })
    identity = await UserIdentity.create({ userId: user.get('id'), provider: OIDC_PROVIDER, subject, email, createdAt: new Date() })
  } else if (mapped && mapped !== user.get('role')) {
    await user.update({ role: mapped })
  }
  if (user.get('disabled')) throw fail('This account is turned off')
  await identity!.update({ lastLoginAt: new Date(), email: email ?? identity!.get('email') })
  sweep()
  const code = randomBytes(24).toString('base64url')
  handoffs.set(code, { userId: user.get('id') as string, proof: p.proof, at: Date.now() })
  return { returnTo: p.returnTo, code }
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Swaps a one-time hand-off code for the account it was made for. A wrong proof uses the code up. */
export function takeHandoff(code: string, proof = ''): string | null {
  const h = handoffs.get(code)
  handoffs.delete(code)
  if (!h || Date.now() - h.at > HANDOFF_MS) return null
  if (h.proof && !same(h.proof, proof)) return null
  return h.userId
}
