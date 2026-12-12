import { fromStars, toStars, type Plugin, type PluginManifest, type Tracker, type TrackerContext, type TrackerEntry, type TrackerState, type TrackerStatus } from '@biblionox/sdk'
import { MEDIA_FIELDS, pickTitle, type Media } from './anilist.js'
import { score } from './meta-util.js'
import { done, fromFuzzy, fuzzyDate, graphql, notSupported, statusOf, tokenFrom } from './tracker-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.anilist-sync',
  name: 'AniList tracking',
  version: '1.0.0',
  sdk: 1,
  description: 'Sends the chapters you read to your AniList manga list (scrobbling), with status, score and dates, and reads changes made there back.',
  provides: ['tracker'],
  permissions: ['network', 'secrets'],
  tracker: { kinds: ['manga'], pull: true, push: true, ratings: true, idKey: 'anilist' },
  connectionSettings: {
    type: 'object',
    properties: {
      clientId: { type: 'string', title: 'Client ID of your AniList API client (anilist.co, Settings, Developer; redirect URL https://anilist.co/api/v2/oauth/pin)' }
    },
    required: ['clientId']
  },
  homepage: 'https://anilist.co'
}

const API = 'https://graphql.anilist.co'

export const TO_ANILIST: Record<TrackerStatus, string> = { want: 'PLANNING', reading: 'CURRENT', paused: 'PAUSED', finished: 'COMPLETED', dnf: 'DROPPED' }
const FROM_ANILIST: Record<string, TrackerStatus> = { PLANNING: 'want', CURRENT: 'reading', REPEATING: 'reading', PAUSED: 'paused', COMPLETED: 'finished', DROPPED: 'dnf' }

const url = (ctx: TrackerContext) => ctx.endpoints?.graphql ?? API
const token = (ctx: TrackerContext) => {
  const t = (ctx.credentials as { token?: string } | undefined)?.token
  if (!t) throw new Error('Link the AniList account first')
  return t
}
const q = <T>(ctx: TrackerContext, query: string, variables: Record<string, unknown> = {}, t = token(ctx)) => graphql<T>(url(ctx), query, variables, { Authorization: `Bearer ${t}` }, 'AniList')

async function viewer(ctx: TrackerContext, t: string) {
  return (await q<{ Viewer: { id: number; name: string } }>(ctx, 'query { Viewer { id name } }', {}, t)).Viewer
}

interface ListEntry {
  mediaId: number
  status?: string
  progress?: number
  score?: number
  startedAt?: { year?: number | null; month?: number | null; day?: number | null }
  completedAt?: { year?: number | null; month?: number | null; day?: number | null }
  updatedAt?: number
  media?: Media
}

export function entryOf(e: ListEntry): TrackerEntry {
  return {
    remoteId: String(e.mediaId),
    title: e.media ? pickTitle(e.media) : '',
    kind: 'manga',
    url: e.media?.siteUrl,
    status: e.status ? FROM_ANILIST[e.status] : undefined,
    chapters: e.progress ?? undefined,
    rating: e.score ? toStars(e.score, 100) : undefined,
    startedAt: fromFuzzy(e.startedAt),
    finishedAt: fromFuzzy(e.completedAt),
    updatedAt: e.updatedAt ? new Date(e.updatedAt * 1000).toISOString() : undefined
  }
}

export const tracker: Tracker = {
  async begin(ctx) {
    const clientId = String(ctx.settings.clientId ?? '').trim()
    if (!/^\d+$/.test(clientId)) throw new Error('Give the numeric client ID of your AniList API client')
    return {
      kind: 'external-url',
      url: `https://anilist.co/api/v2/oauth/authorize?client_id=${clientId}&response_type=token`,
      message: 'Approve access on AniList, then copy the token it shows (or the address of the page you land on) and paste it here.'
    }
  },
  async finish(ctx, input) {
    const t = tokenFrom(input)
    if (!t) throw new Error('Paste the token AniList showed')
    const v = await viewer(ctx, t)
    return done({ token: t, userId: v.id }, v.name)
  },
  async test(ctx) {
    const v = await viewer(ctx, token(ctx))
    return { ok: true, account: v.name }
  },
  async search(ctx, query) {
    const id = query.externalIds?.anilist
    const data = await q<{ Page: { media: Media[] } }>(
      ctx,
      `query ($search: String, $id: Int) { Page(perPage: 8) { media(search: $search, id: $id, type: MANGA) { ${MEDIA_FIELDS} } } }`,
      id ? { id: Number(id) } : { search: query.series ?? query.title }
    )
    return data.Page.media.map((m) => {
      const titles = [m.title?.english, m.title?.romaji, m.title?.native, ...(m.synonyms ?? [])].filter((x): x is string => !!x)
      return {
        remoteId: String(m.id),
        title: pickTitle(m),
        year: m.startDate?.year ? String(m.startDate.year) : undefined,
        url: m.siteUrl,
        coverUrl: m.coverImage?.large ?? undefined,
        confidence: id ? 1 : Math.max(0, ...titles.map((t) => score({ title: query.series ?? query.title }, t, undefined)))
      }
    })
  },
  async library(ctx) {
    const userId = (ctx.credentials as { userId?: number } | undefined)?.userId ?? (await viewer(ctx, token(ctx))).id
    const data = await q<{ MediaListCollection: { lists: { entries: ListEntry[] }[] } }>(
      ctx,
      `query ($uid: Int!) { MediaListCollection(userId: $uid, type: MANGA) { lists { entries { mediaId status progress score(format: POINT_100) startedAt { year month day } completedAt { year month day } updatedAt media { id title { romaji english native } siteUrl } } } } }`,
      { uid: userId }
    )
    const seen = new Set<number>()
    const entries = data.MediaListCollection.lists.flatMap((l) => l.entries).filter((e) => !seen.has(e.mediaId) && seen.add(e.mediaId))
    return { entries: entries.map(entryOf) }
  },
  async update(ctx, remoteId, state: TrackerState) {
    const vars: Record<string, unknown> = { mediaId: Number(remoteId) }
    const status = statusOf(state)
    if (status) vars.status = TO_ANILIST[status]
    if (state.chapters !== undefined) vars.progress = Math.floor(state.chapters)
    if (state.rating !== undefined) vars.scoreRaw = fromStars(state.rating, 100)
    if (state.startedAt) vars.startedAt = fuzzyDate(state.startedAt)
    if (state.finishedAt && status === 'finished') vars.completedAt = fuzzyDate(state.finishedAt)
    const data = await q<{ SaveMediaListEntry: { id: number; media?: { siteUrl?: string } } }>(
      ctx,
      `mutation ($mediaId: Int, $status: MediaListStatus, $progress: Int, $scoreRaw: Int, $startedAt: FuzzyDateInput, $completedAt: FuzzyDateInput) {
        SaveMediaListEntry(mediaId: $mediaId, status: $status, progress: $progress, scoreRaw: $scoreRaw, startedAt: $startedAt, completedAt: $completedAt) { id media { siteUrl } }
      }`,
      vars
    )
    return { remoteId, url: data.SaveMediaListEntry.media?.siteUrl }
  },
  pushHighlights: notSupported('highlights')
}

const plugin: Plugin = {
  register(api) {
    api.register('tracker', tracker)
  }
}
export default plugin
