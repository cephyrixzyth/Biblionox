import { randomBytes } from 'node:crypto'
import { fromStars, toStars, type Plugin, type PluginManifest, type Tracker, type TrackerContext, type TrackerCredentials, type TrackerEntry, type TrackerState, type TrackerStatus } from '@biblionox/sdk'
import { USER_AGENT, score } from './meta-util.js'
import { day, done, notSupported, statusOf } from './tracker-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.myanimelist',
  name: 'MyAnimeList',
  version: '1.0.0',
  sdk: 1,
  description: 'Sends the chapters you read to your MyAnimeList manga list (scrobbling), with status, score and dates, and reads changes made there back.',
  provides: ['tracker'],
  permissions: ['network', 'secrets'],
  tracker: { kinds: ['manga'], pull: true, push: true, ratings: true, idKey: 'mal' },
  connectionSettings: {
    type: 'object',
    properties: {
      clientId: { type: 'string', title: 'Client ID of your MyAnimeList API client (myanimelist.net/apiconfig)' },
      clientSecret: { type: 'string', title: 'Client secret (only for "web" clients)', secret: true }
    },
    required: ['clientId']
  },
  homepage: 'https://myanimelist.net'
}

const API = 'https://api.myanimelist.net/v2'
const AUTH = 'https://myanimelist.net/v1/oauth2'

export const TO_MAL: Record<TrackerStatus, string> = { want: 'plan_to_read', reading: 'reading', paused: 'on_hold', finished: 'completed', dnf: 'dropped' }
const FROM_MAL: Record<string, TrackerStatus> = { plan_to_read: 'want', reading: 'reading', on_hold: 'paused', completed: 'finished', dropped: 'dnf' }

interface Creds {
  accessToken: string
  refreshToken: string
  expires: number
}

const api = (ctx: TrackerContext) => ctx.endpoints?.api ?? API
const auth = (ctx: TrackerContext) => ctx.endpoints?.auth ?? AUTH

async function tokenRequest(ctx: TrackerContext, form: Record<string, string>): Promise<Creds> {
  const body = new URLSearchParams({ client_id: String(ctx.settings.clientId ?? ''), ...form })
  if (ctx.settings.clientSecret) body.set('client_secret', String(ctx.settings.clientSecret))
  const res = await fetch(`${auth(ctx)}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT }, body })
  if (!res.ok) throw new Error(`MyAnimeList refused the sign-in (${res.status}). Link the account again.`)
  const t = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number }
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expires: Date.now() + t.expires_in * 1000 }
}

/** The current token, refreshed when it is about to run out. A refresh is handed back to be stored. */
async function session(ctx: TrackerContext): Promise<{ creds: Creds; fresh?: TrackerCredentials }> {
  const c = ctx.credentials as Creds | undefined
  if (!c?.accessToken) throw new Error('Link the MyAnimeList account first')
  if (c.expires > Date.now() + 60_000) return { creds: c }
  const next = await tokenRequest(ctx, { grant_type: 'refresh_token', refresh_token: c.refreshToken })
  return { creds: next, fresh: { ...next } }
}

async function call<T>(ctx: TrackerContext, path: string, init: RequestInit = {}): Promise<{ body: T; fresh?: TrackerCredentials }> {
  const { creds, fresh } = await session(ctx)
  const res = await fetch(`${api(ctx)}${path}`, { ...init, headers: { Authorization: `Bearer ${creds.accessToken}`, 'User-Agent': USER_AGENT, ...(init.headers ?? {}) } })
  if (res.status === 401) throw new Error('MyAnimeList refused the sign-in. Link the account again.')
  if (!res.ok) throw new Error(`MyAnimeList answered ${res.status}`)
  return { body: (await res.json()) as T, fresh }
}

interface Manga {
  id: number
  title: string
  alternative_titles?: { en?: string; ja?: string; synonyms?: string[] }
  start_date?: string
  main_picture?: { medium?: string; large?: string }
  authors?: { node: { first_name?: string; last_name?: string } }[]
}

interface ListStatus {
  status?: string
  score?: number
  num_chapters_read?: number
  start_date?: string
  finish_date?: string
  updated_at?: string
}

export function entryOf(node: Manga, s: ListStatus): TrackerEntry {
  return {
    remoteId: String(node.id),
    title: node.alternative_titles?.en || node.title,
    kind: 'manga',
    url: `https://myanimelist.net/manga/${node.id}`,
    status: s.status ? FROM_MAL[s.status] : undefined,
    chapters: s.num_chapters_read,
    rating: s.score ? toStars(s.score, 10) : undefined,
    startedAt: s.start_date,
    finishedAt: s.finish_date,
    updatedAt: s.updated_at
  }
}

export const tracker: Tracker = {
  async begin(ctx) {
    const clientId = String(ctx.settings.clientId ?? '').trim()
    if (!clientId) throw new Error('Give the client ID of your MyAnimeList API client')
    // PKCE with the "plain" method, the only one MyAnimeList accepts.
    const verifier = randomBytes(48).toString('base64url')
    const state = randomBytes(8).toString('hex')
    return {
      kind: 'external-url',
      url: `https://myanimelist.net/v1/oauth2/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&code_challenge=${verifier}&code_challenge_method=plain&state=${state}`,
      message: 'Approve access on MyAnimeList. You land on your client\'s redirect address (it may not load): copy that whole address and paste it here.',
      state: { verifier, state }
    }
  },
  async finish(ctx, input) {
    const pasted = (input.pastedUrl ?? input.token ?? '').trim()
    const params = new URL(pasted.includes('?') ? pasted : `http://x/?code=${pasted}`).searchParams
    const code = params.get('code')
    if (!code) throw new Error('That address has no code in it. Paste the whole address you landed on.')
    const st = ctx.state as { verifier?: string; state?: string } | undefined
    if (!st?.verifier) throw new Error('Start linking again')
    if (params.get('state') && st.state && params.get('state') !== st.state) throw new Error('That address is from another sign-in. Start linking again.')
    const creds = await tokenRequest(ctx, { grant_type: 'authorization_code', code, code_verifier: st.verifier })
    const me = await call<{ name: string }>({ ...ctx, credentials: { ...creds } }, '/users/@me')
    return done({ ...creds, ...(me.fresh ?? {}) }, me.body.name)
  },
  async test(ctx) {
    const me = await call<{ name: string }>(ctx, '/users/@me')
    return { ok: true, account: me.body.name, credentials: me.fresh }
  },
  async search(ctx, query) {
    const id = query.externalIds?.mal
    if (id) return [{ remoteId: id, title: query.series ?? query.title, url: `https://myanimelist.net/manga/${id}`, confidence: 1 }]
    const res = await call<{ data: { node: Manga }[] }>(ctx, `/manga?q=${encodeURIComponent((query.series ?? query.title).slice(0, 64))}&limit=8&fields=alternative_titles,start_date,main_picture,authors{first_name,last_name}`)
    return res.body.data.map(({ node }) => {
      const titles = [node.title, node.alternative_titles?.en, node.alternative_titles?.ja, ...(node.alternative_titles?.synonyms ?? [])].filter((x): x is string => !!x)
      const authors = (node.authors ?? []).map((a) => [a.node.first_name, a.node.last_name].filter(Boolean).join(' '))
      return {
        remoteId: String(node.id),
        title: node.alternative_titles?.en || node.title,
        authors,
        year: node.start_date?.slice(0, 4),
        url: `https://myanimelist.net/manga/${node.id}`,
        coverUrl: node.main_picture?.medium,
        confidence: Math.max(0, ...titles.map((t) => score({ title: query.series ?? query.title, author: query.author }, t, authors)))
      }
    })
  },
  async library(ctx, cursor) {
    const path = cursor ?? '/users/@me/mangalist?fields=list_status,alternative_titles&limit=100&nsfw=true'
    const res = await call<{ data: { node: Manga; list_status: ListStatus }[]; paging?: { next?: string } }>(ctx, path)
    const next = res.body.paging?.next ? res.body.paging.next.replace(/^https?:\/\/[^/]+\/v2/, '') : undefined
    return { entries: res.body.data.map((d) => entryOf(d.node, d.list_status)), cursor: next, credentials: res.fresh }
  },
  async update(ctx, remoteId, state: TrackerState) {
    const form = new URLSearchParams()
    const status = statusOf(state)
    if (status) form.set('status', TO_MAL[status])
    if (state.chapters !== undefined) form.set('num_chapters_read', String(Math.floor(state.chapters)))
    if (state.rating !== undefined) form.set('score', String(fromStars(state.rating, 10)))
    if (state.startedAt) form.set('start_date', day(state.startedAt)!)
    if (state.finishedAt && status === 'finished') form.set('finish_date', day(state.finishedAt)!)
    const res = await call<ListStatus>(ctx, `/manga/${encodeURIComponent(remoteId)}/my_list_status`, { method: 'PATCH', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form })
    return { remoteId, url: `https://myanimelist.net/manga/${remoteId}`, credentials: res.fresh }
  },
  pushHighlights: notSupported('highlights')
}

const plugin: Plugin = {
  register(api) {
    api.register('tracker', tracker)
  }
}
export default plugin
