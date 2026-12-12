import type { MetadataCandidate, MetadataQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { getJson, plainText, score } from './meta-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.anilist',
  name: 'AniList',
  version: '1.0.0',
  sdk: 1,
  description: 'Manga, manhwa and light novel details from AniList: titles in every script, staff, genres, chapter counts and covers. No sign-in needed.',
  provides: ['metadata-provider'],
  permissions: ['network'],
  metadataKinds: ['manga'],
  settings: {
    type: 'object',
    properties: {
      titleLanguage: { type: 'string', title: 'Title to use: english, romaji or native', default: 'english' },
      adult: { type: 'boolean', title: 'Include adult titles', default: false }
    }
  }
}

export const MEDIA_FIELDS = `id idMal title { romaji english native } synonyms description(asHtml: false) chapters volumes status
  startDate { year month day } genres tags { name rank isMediaSpoiler } coverImage { extraLarge large } siteUrl countryOfOrigin isAdult format
  staff(perPage: 10, sort: RELEVANCE) { edges { role node { name { full } } } }`

const SEARCH = `query ($search: String, $id: Int, $adult: Boolean) {
  Page(perPage: 10) { media(search: $search, id: $id, type: MANGA, isAdult: $adult) { ${MEDIA_FIELDS} } }
}`

export interface Media {
  id: number
  idMal?: number | null
  title?: { romaji?: string | null; english?: string | null; native?: string | null }
  synonyms?: string[]
  description?: string | null
  chapters?: number | null
  volumes?: number | null
  status?: string | null
  startDate?: { year?: number | null; month?: number | null; day?: number | null }
  genres?: string[]
  tags?: { name: string; rank?: number; isMediaSpoiler?: boolean }[]
  coverImage?: { extraLarge?: string | null; large?: string | null }
  siteUrl?: string
  countryOfOrigin?: string
  isAdult?: boolean
  format?: string
  staff?: { edges?: { role?: string; node?: { name?: { full?: string } } }[] }
}

const pad = (n?: number | null) => (n ? String(n).padStart(2, '0') : undefined)

export function pickTitle(m: Media, language = 'english') {
  const t = m.title ?? {}
  const order = language === 'native' ? [t.native, t.romaji, t.english] : language === 'romaji' ? [t.romaji, t.english, t.native] : [t.english, t.romaji, t.native]
  return order.find((x): x is string => !!x) ?? ''
}

export function toCandidate(m: Media, query: MetadataQuery, language = 'english'): MetadataCandidate {
  const credits = (m.staff?.edges ?? [])
    .map((e) => ({ name: e.node?.name?.full ?? '', role: /art|illustrat/i.test(e.role ?? '') ? (/story/i.test(e.role ?? '') ? 'writer' : 'artist') : 'writer' }))
    .filter((c) => c.name)
  const writers = credits.filter((c) => c.role === 'writer').map((c) => c.name)
  const wanted = query.series ?? query.title
  const titles = [m.title?.english, m.title?.romaji, m.title?.native, ...(m.synonyms ?? [])].filter((x): x is string => !!x)
  // Best of every title the series goes by, so a romaji search still matches the English record.
  let confidence = Math.max(...titles.map((t) => score({ title: wanted, author: query.author }, t, writers.length ? writers : credits.map((c) => c.name))), 0)
  const date = m.startDate?.year ? [m.startDate.year, pad(m.startDate.month), pad(m.startDate.day)].filter(Boolean).join('-') : undefined
  const ids: Record<string, string> = { anilist: String(m.id) }
  if (m.idMal) ids.mal = String(m.idMal)
  if (query.issue) confidence = Math.min(confidence, 0.95)
  return {
    title: pickTitle(m, language),
    authors: [...new Set(writers.length ? writers : credits.map((c) => c.name))],
    credits,
    description: plainText(m.description),
    publishedDate: date,
    language: m.countryOfOrigin === 'KR' ? 'ko' : m.countryOfOrigin === 'CN' ? 'zh' : m.countryOfOrigin === 'JP' ? 'ja' : undefined,
    series: [{ name: pickTitle(m, language) }],
    subjects: [...(m.genres ?? []), ...(m.tags ?? []).filter((t) => !t.isMediaSpoiler && (t.rank ?? 0) >= 60).map((t) => t.name)].slice(0, 15),
    genres: m.genres,
    ageRating: m.isAdult ? 'Adults Only 18+' : undefined,
    coverUrl: m.coverImage?.extraLarge ?? m.coverImage?.large ?? undefined,
    rightToLeft: m.countryOfOrigin === 'JP' ? true : undefined,
    externalIds: ids,
    confidence
  }
}

export async function searchAniList(query: MetadataQuery, settings: Record<string, unknown>, endpoint = 'https://graphql.anilist.co'): Promise<MetadataCandidate[]> {
  if (query.kind && query.kind !== 'manga') return []
  const search = query.series ?? query.title
  if (!search) return []
  const body = await getJson<{ data?: { Page?: { media?: Media[] } }; errors?: { message: string }[] }>(
    endpoint,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: SEARCH, variables: { search, adult: settings.adult ? undefined : false } }) },
    'AniList'
  )
  if (body.errors?.length) throw new Error(`AniList: ${body.errors[0].message}`)
  const language = String(settings.titleLanguage ?? 'english')
  return (body.data?.Page?.media ?? []).map((m) => toCandidate(m, query, language)).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
}

let settings: () => Record<string, unknown> = () => ({})

const plugin: Plugin = {
  register(api) {
    settings = () => api.settings()
    api.register('metadata-provider', { search: (query: MetadataQuery) => searchAniList(query, settings()) })
  }
}
export default plugin
