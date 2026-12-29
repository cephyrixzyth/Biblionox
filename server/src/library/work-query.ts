import type { MetadataCandidate, MetadataKind, MetadataQuery } from '@biblionox/sdk'
import { recordProvider } from './metadata.js'
import { Contributor, Edition, EditionContributor, Holding, Library, Series, Work, WorkContributor, WorkSeries } from '../model/index.js'

const include = [
  { model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
  { model: WorkSeries, as: 'seriesLinks', include: [{ model: Series, as: 'series' }] },
  {
    model: Edition,
    as: 'editions',
    include: [
      { model: Holding, as: 'holdings', include: [{ model: Library, as: 'library' }] },
      { model: EditionContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] }
    ]
  }
]

export async function loadWork(workId: string) {
  const work = await Work.findByPk(workId, { include })
  if (!work) throw new Error('Work not found')
  return work
}

/** What kind of book a work is, for choosing providers and trackers. */
export function kindOf(work: Work): MetadataKind {
  const editions = (work.get('editions') as Edition[]) ?? []
  const libraries = editions.flatMap((e) => ((e.get('holdings') as Holding[]) ?? []).map((h) => h.get('library') as Library | null)).filter(Boolean) as Library[]
  if (libraries.some((l) => l.get('type') === 'manga')) return 'manga'
  const formats = new Set(editions.map((e) => e.get('format') as string))
  if (formats.has('comic')) return 'comic'
  if (formats.size === 1 && formats.has('audiobook')) return 'audiobook'
  if (libraries.length && libraries.every((l) => l.get('type') === 'audiobooks')) return 'audiobook'
  return 'book'
}

const firstAuthor = (work: Work) => {
  const credits = ((work.get('credits') as WorkContributor[]) ?? []).slice().sort((a, b) => (a.get('position') as number) - (b.get('position') as number))
  const c = credits.find((x) => ['author', 'writer'].includes(x.get('role') as string)) ?? credits[0]
  return c ? ((c.get('contributor') as Contributor).get('name') as string) : undefined
}

/** The search a work's own details make. Comics search by series and issue number. */
export function queryFor(work: Work, kind: MetadataKind = kindOf(work)): MetadataQuery {
  const editions = (work.get('editions') as Edition[]) ?? []
  const link = ((work.get('seriesLinks') as WorkSeries[]) ?? [])[0]
  const series = link ? ((link.get('series') as Series).get('name') as string) : undefined
  const isbn = editions.map((e) => e.get('isbn') as string | null).find(Boolean) ?? undefined
  const asin = (editions.find((e) => e.get('format') === 'audiobook' && e.get('asin'))?.get('asin') as string | undefined) ?? undefined
  const q: MetadataQuery = { title: work.get('title') as string, author: firstAuthor(work), kind }
  if (isbn) q.isbn = isbn
  if (asin && kind === 'audiobook') q.asin = asin
  if ((kind === 'comic' || kind === 'manga') && series) {
    q.series = series
    if (link.get('position')) q.issue = String(link.get('position'))
  }
  const year = editions.map((e) => (e.get('releaseDate') as string | null)?.slice(0, 4)).find(Boolean)
  if (year) q.year = year
  return q
}

/** Fields stored per provider, so a refresh replaces the provider's own snapshot and never a user's edit. */
export const STORED_FIELDS: (keyof MetadataCandidate)[] = [
  'title',
  'subtitle',
  'description',
  'publisher',
  'publishedDate',
  'language',
  'subjects',
  'coverUrl',
  'authors',
  'narrators',
  'series',
  'durationSec',
  'chapters',
  'pageCount',
  'issueNumber',
  'volume',
  'credits',
  'genres',
  'ageRating',
  'ddc',
  'lcc',
  'rightToLeft',
  'isbn',
  'asin'
]

/**
 * Stores a chosen match: every field under the provider's name, the provider's ids on the work,
 * and for comics and manga the series ids (trackers follow a series, not a chapter).
 */
export async function applyCandidate(workId: string, candidate: MetadataCandidate & { provider: string }) {
  for (const field of STORED_FIELDS) {
    const value = candidate[field]
    if (value !== undefined && value !== null && !(Array.isArray(value) && !value.length)) await recordProvider('work', workId, candidate.provider, field, value)
  }
  const work = await loadWork(workId)
  const ids = { ...((work.get('externalIds') as Record<string, string>) ?? {}), ...(candidate.externalIds ?? {}) }
  if (candidate.isbn && !ids.isbn) ids.isbn = candidate.isbn
  if (candidate.asin && !ids.asin) ids.asin = candidate.asin
  work.set('externalIds', ids)
  await work.save()

  // Fill identifiers an edition doesn't have yet; never overwrite what the file or the user gave.
  const editions = (work.get('editions') as Edition[]) ?? []
  for (const e of editions) {
    let changed = false
    if (candidate.asin && e.get('format') === 'audiobook' && !e.get('asin')) {
      e.set('asin', candidate.asin)
      changed = true
    }
    if (candidate.isbn && e.get('format') !== 'audiobook' && !e.get('isbn') && editions.length === 1) {
      e.set('isbn', candidate.isbn.replace(/-/g, '').slice(0, 17))
      changed = true
    }
    if (changed) await e.save()
  }

  const seriesIds = Object.fromEntries(Object.entries(candidate.externalIds ?? {}).filter(([k]) => ['anilist', 'mal', 'mangaupdates', 'comicvineVolume'].includes(k)))
  const link = ((work.get('seriesLinks') as WorkSeries[]) ?? [])[0]
  if (link && Object.keys(seriesIds).length) {
    const series = link.get('series') as Series
    series.set('externalIds', { ...seriesIds, ...((series.get('externalIds') as Record<string, string>) ?? {}) })
    await series.save()
  }
}
