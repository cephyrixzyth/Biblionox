import { fromStars, type Plugin, type PluginManifest, type Tracker, type TrackerContext, type TrackerCredentials, type TrackerState, type TrackerStatus } from '@biblionox/sdk'
import { USER_AGENT, score } from './meta-util.js'
import { done, notSupported, statusOf } from './tracker-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.mangaupdates-sync',
  name: 'MangaUpdates tracking',
  version: '1.0.0',
  sdk: 1,
  description: 'Sends the chapters you read to your MangaUpdates lists (scrobbling), with list and rating.',
  provides: ['tracker'],
  permissions: ['network', 'secrets'],
  tracker: { kinds: ['manga'], push: true, ratings: true, idKey: 'mangaupdates' },
  connectionSettings: {
    type: 'object',
    properties: {
      username: { type: 'string', title: 'MangaUpdates username' },
      password: { type: 'string', title: 'Password', secret: true }
    },
    required: ['username', 'password']
  },
  homepage: 'https://www.mangaupdates.com'
}

const API = 'https://api.mangaupdates.com/v1'

/** MangaUpdates' standard list ids. */
export const LISTS: Record<TrackerStatus, number> = { reading: 0, want: 1, finished: 2, dnf: 3, paused: 4 }

const base = (ctx: TrackerContext) => ctx.endpoints?.api ?? API

async function login(ctx: TrackerContext): Promise<{ token: string; uid?: number }> {
  const res = await fetch(`${base(ctx)}/account/login`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({ username: ctx.settings.username, password: ctx.settings.password })
  })
  const body = (await res.json().catch(() => ({}))) as { status?: string; reason?: string; context?: { session_token?: string; uid?: number } }
  if (!res.ok || !body.context?.session_token) throw new Error(`MangaUpdates refused the sign-in${body.reason ? `: ${body.reason}` : ''}`)
  return { token: body.context.session_token, uid: body.context.uid }
}

/** Calls the API, signing in again once if the session ran out. A new session is handed back to be stored. */
async function call(ctx: TrackerContext, path: string, init: RequestInit = {}): Promise<{ res: Response; fresh?: TrackerCredentials }> {
  let token = (ctx.credentials as { token?: string } | undefined)?.token
  let fresh: TrackerCredentials | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!token) {
      fresh = await login(ctx)
      token = fresh.token as string
    }
    const res = await fetch(`${base(ctx)}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': USER_AGENT, ...(init.headers ?? {}) } })
    if (res.status === 401 && attempt === 0) {
      token = undefined
      continue
    }
    return { res, fresh }
  }
  throw new Error('MangaUpdates refused the sign-in')
}

export const tracker: Tracker = {
  async begin(ctx) {
    const s = await login(ctx)
    return done(s, String(ctx.settings.username))
  },
  async finish(ctx) {
    const s = await login(ctx)
    return done(s, String(ctx.settings.username))
  },
  async test(ctx) {
    const { res, fresh } = await call(ctx, '/account/profile')
    if (!res.ok) throw new Error(`MangaUpdates answered ${res.status}`)
    const me = (await res.json()) as { username?: string }
    return { ok: true, account: me.username, credentials: fresh }
  },
  async search(ctx, query) {
    const id = query.externalIds?.mangaupdates
    if (id) return [{ remoteId: id, title: query.series ?? query.title, confidence: 1 }]
    const { res } = await call(ctx, '/series/search', { method: 'POST', body: JSON.stringify({ search: query.series ?? query.title, perpage: 8 }) })
    if (!res.ok) throw new Error(`MangaUpdates answered ${res.status}`)
    const body = (await res.json()) as { results?: { record: { series_id: number; title: string; url?: string; year?: string; image?: { url?: { thumb?: string } } }; hit_title?: string }[] }
    return (body.results ?? []).map(({ record, hit_title }) => ({
      remoteId: String(record.series_id),
      title: record.title,
      year: record.year,
      url: record.url,
      coverUrl: record.image?.url?.thumb,
      confidence: Math.max(score({ title: query.series ?? query.title }, record.title, undefined), score({ title: query.series ?? query.title }, hit_title, undefined))
    }))
  },
  library: notSupported('reading your lists back'),
  async update(ctx, remoteId, state: TrackerState) {
    const status = statusOf(state) ?? 'reading'
    const item = { series: { id: Number(remoteId) }, list_id: LISTS[status], status: state.chapters !== undefined ? { chapter: Math.floor(state.chapters) } : undefined }
    const current = await call(ctx, `/lists/series/${remoteId}`)
    let fresh = current.fresh
    const path = current.res.status === 404 ? '/lists/series' : '/lists/series/update'
    if (current.res.status !== 404 && !current.res.ok) throw new Error(`MangaUpdates answered ${current.res.status}`)
    const ctx2 = fresh ? { ...ctx, credentials: fresh } : ctx
    const r = await call(ctx2, path, { method: 'POST', body: JSON.stringify([item]) })
    fresh = r.fresh ?? fresh
    if (!r.res.ok) throw new Error(`MangaUpdates answered ${r.res.status}`)
    if (state.rating !== undefined) {
      const rated = await call(fresh ? { ...ctx, credentials: fresh } : ctx, `/series/${remoteId}/rating`, { method: 'PUT', body: JSON.stringify({ rating: fromStars(state.rating, 10) }) })
      if (!rated.res.ok) throw new Error(`MangaUpdates answered ${rated.res.status} to the rating`)
    }
    return { remoteId, credentials: fresh }
  },
  pushHighlights: notSupported('highlights')
}

const plugin: Plugin = {
  register(api) {
    api.register('tracker', tracker)
  }
}
export default plugin
