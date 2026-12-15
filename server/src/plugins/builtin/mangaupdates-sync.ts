import { fromStars, toStars, type Plugin, type PluginManifest, type Tracker, type TrackerContext, type TrackerCredentials, type TrackerEntry, type TrackerState, type TrackerStatus } from '@biblionox/sdk'
import { USER_AGENT, score } from './meta-util.js'
import { done, notSupported, statusOf } from './tracker-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.mangaupdates-sync',
  name: 'MangaUpdates tracking',
  version: '1.1.0',
  sdk: 1,
  description: 'Sends the chapters you read to your MangaUpdates lists (scrobbling), with list and rating, and reads your lists back.',
  provides: ['tracker'],
  permissions: ['network', 'secrets'],
  tracker: { kinds: ['manga'], pull: true, push: true, ratings: true, idKey: 'mangaupdates' },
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

/** What each kind of list means. A list someone made has one of these kinds too. */
const FROM_TYPE: Record<string, TrackerStatus> = { read: 'reading', wish: 'want', complete: 'finished', unfinished: 'dnf', hold: 'paused' }

const PER_PAGE = 100

interface ListRow {
  record?: { series?: { id?: number; title?: string; url?: string }; status?: { chapter?: number | null } }
  metadata?: { user_rating?: number | null }
}

export function entryOf(row: ListRow, type: string): TrackerEntry | null {
  const s = row.record?.series
  if (!s?.id) return null
  return {
    remoteId: String(s.id),
    title: s.title ?? '',
    kind: 'manga',
    url: s.url,
    status: FROM_TYPE[type],
    chapters: row.record?.status?.chapter ?? undefined,
    rating: row.metadata?.user_rating ? toStars(row.metadata.user_rating, 10) : undefined
  }
}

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
  async library(ctx, cursor) {
    // The cursor holds the lists still to read, so they are only asked for once.
    let fresh: TrackerCredentials | undefined
    const ask = async (path: string, init?: RequestInit) => {
      const r = await call(fresh ? { ...ctx, credentials: fresh } : ctx, path, init)
      fresh = r.fresh ?? fresh
      if (!r.res.ok) throw new Error(`MangaUpdates answered ${r.res.status}`)
      return r.res.json()
    }
    let at: { lists: { id: number; type: string }[]; page: number }
    if (cursor) at = JSON.parse(cursor)
    else {
      const lists = (await ask('/lists')) as { list_id: number; type?: string }[]
      at = { lists: lists.filter((l) => FROM_TYPE[l.type ?? '']).map((l) => ({ id: l.list_id, type: l.type! })), page: 1 }
    }
    const [list, ...rest] = at.lists
    if (!list) return { entries: [], credentials: fresh }
    const body = (await ask(`/lists/${list.id}/search`, { method: 'POST', body: JSON.stringify({ page: at.page, perpage: PER_PAGE }) })) as { total_hits?: number; per_page?: number; results?: ListRow[] }
    const rows = body.results ?? []
    const more = rows.length > 0 && at.page * (body.per_page || PER_PAGE) < (body.total_hits ?? 0)
    const next = more ? { lists: at.lists, page: at.page + 1 } : rest.length ? { lists: rest, page: 1 } : null
    return { entries: rows.map((r) => entryOf(r, list.type)).filter((e): e is TrackerEntry => !!e), cursor: next ? JSON.stringify(next) : undefined, credentials: fresh }
  },
  async update(ctx, remoteId, state: TrackerState) {
    const status = statusOf(state) ?? 'reading'
    const item = { series: { id: Number(remoteId) }, list_id: LISTS[status], status: state.chapters !== undefined ? { chapter: Math.floor(state.chapters) } : undefined }
    const current = await call(ctx, `/lists/series/${remoteId}`)
    let fresh = current.fresh
    const path = current.res.status === 404 ? '/lists/series' : '/lists/series/update'
    if (current.res.status !== 404 && !current.res.ok) throw new Error(`MangaUpdates answered ${current.res.status}`)
    if (current.res.ok) {
      // A series on a list the person made stays there while that list means the same thing.
      const now = (await current.res.json().catch(() => ({}))) as { list_id?: number; list_type?: string }
      if (now.list_id !== undefined && FROM_TYPE[now.list_type ?? ''] === status) item.list_id = now.list_id
    }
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
