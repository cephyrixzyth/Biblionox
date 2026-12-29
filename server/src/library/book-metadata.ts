import { findOrCreateContributor, findOrCreateSeries } from './people.js'
import type { MetadataCandidate } from '@biblionox/sdk'
import { MetadataValue, Contributor, Edition, EditionContributor, Series, Work, WorkContributor, WorkSeries } from '../model/index.js'
import { USER_SOURCE, providerSource, setOverride, clearOverride } from './metadata.js'
import { sortKey } from './catalog.js'
import { keepingBefore } from './work-changes.js'
import { applyCandidate, loadWork } from './work-query.js'

/** What the files said before any provider or edit, kept so effective values can fall back to it. */
export const FILE_SOURCE = 'file'

/** The details of a book as shown and as written into its files. */
export interface BookMeta {
  title: string
  subtitle?: string
  authors: string[]
  narrators: string[]
  description?: string
  publisher?: string
  publishedDate?: string
  language?: string
  subjects: string[]
  genres: string[]
  series?: { name: string; position?: string }
  isbn?: string
  asin?: string
  issueNumber?: string
  volume?: string
  credits: { name: string; role: string }[]
  ageRating?: string
  /** Dewey and Library of Congress numbers. */
  ddc?: string
  lcc?: string
  rightToLeft?: boolean
  coverUrl?: string
  chapters?: MetadataCandidate['chapters']
}

/** Fields a person can edit; the rest come only from providers and files. */
export const EDITABLE = ['title', 'subtitle', 'authors', 'narrators', 'description', 'publisher', 'publishedDate', 'language', 'subjects', 'series', 'isbn', 'asin', 'issueNumber', 'genres', 'ageRating', 'ddc', 'lcc'] as const
export type EditableField = (typeof EDITABLE)[number]

const sorted = <T extends WorkContributor | EditionContributor>(list: T[] | undefined) => (list ?? []).slice().sort((a, b) => (a.get('position') as number) - (b.get('position') as number))
const names = (list: (WorkContributor | EditionContributor)[], roles: string[]) =>
  sorted(list)
    .filter((c) => roles.includes(c.get('role') as string))
    .map((c) => (c.get('contributor') as Contributor).get('name') as string)

/** The book's own details from the library rows: what the scan or import found. */
export function fromRows(work: Work): Partial<BookMeta> {
  const editions = (work.get('editions') as Edition[]) ?? []
  const first = editions.find((e) => e.get('isbn')) ?? editions[0]
  const link = ((work.get('seriesLinks') as WorkSeries[]) ?? [])[0]
  const credits = (work.get('credits') as WorkContributor[]) ?? []
  const editionCredits = editions.flatMap((e) => ((e.get('credits') as EditionContributor[]) ?? []))
  return {
    title: work.get('title') as string,
    subtitle: (work.get('subtitle') as string) ?? undefined,
    authors: names(credits, ['author', 'writer']),
    narrators: names([...credits, ...editionCredits], ['narrator']),
    description: (work.get('description') as string) ?? undefined,
    publisher: (first?.get('publisher') as string) ?? undefined,
    publishedDate: (first?.get('releaseDate') as string) ?? undefined,
    language: ((work.get('language') as string) ?? (first?.get('language') as string)) || undefined,
    isbn: (editions.map((e) => e.get('isbn') as string).find(Boolean) as string) ?? undefined,
    asin: (editions.map((e) => e.get('asin') as string).find(Boolean) as string) ?? undefined,
    series: link ? { name: (link.get('series') as Series).get('name') as string, position: (link.get('position') as string) ?? undefined } : undefined,
    issueNumber: link ? ((link.get('position') as string) ?? undefined) : undefined,
    credits: sorted(credits).map((c) => ({ name: (c.get('contributor') as Contributor).get('name') as string, role: c.get('role') as string }))
  }
}

/** Every stored value for a work, by field and source. */
export async function storedValues(workId: string) {
  const rows = await MetadataValue.findAll({ where: { entityType: 'work', entityId: workId } })
  const out = new Map<string, Map<string, unknown>>()
  for (const r of rows) {
    const f = r.get('field') as string
    if (!out.has(f)) out.set(f, new Map())
    out.get(f)!.set(r.get('source') as string, r.get('value'))
  }
  return out
}

/**
 * The details shown for a book: the user's edit, else the first provider in priority order, else
 * what the files said. Providers that aren't in the order list come after, newest plugin last.
 */
export async function effectiveBook(workId: string, providerOrder: string[]): Promise<BookMeta & { sources: Record<string, string> }> {
  const work = await loadWork(workId)
  const rows = fromRows(work)
  const stored = await storedValues(workId)
  const sources: Record<string, string> = {}
  const pick = <K extends keyof BookMeta>(field: K, fallback: BookMeta[K] | undefined, storedField: string = field): BookMeta[K] | undefined => {
    const bySource = stored.get(storedField)
    if (bySource?.has(USER_SOURCE)) {
      sources[field] = USER_SOURCE
      return bySource.get(USER_SOURCE) as BookMeta[K]
    }
    const providers = [...providerOrder.map(providerSource), ...[...(bySource?.keys() ?? [])].filter((s) => s.startsWith('provider:') && !providerOrder.map(providerSource).includes(s))]
    for (const p of providers) {
      if (bySource?.has(p)) {
        sources[field] = p
        return bySource.get(p) as BookMeta[K]
      }
    }
    if (bySource?.has(FILE_SOURCE)) {
      sources[field] = FILE_SOURCE
      return bySource.get(FILE_SOURCE) as BookMeta[K]
    }
    if (fallback !== undefined) sources[field] = FILE_SOURCE
    return fallback
  }
  const seriesValue = (() => {
    const v = pick('series', rows.series as BookMeta['series'])
    // Providers store a list of series; the first is the main one.
    return Array.isArray(v) ? (v[0] as BookMeta['series']) : v
  })()
  return {
    title: pick('title', rows.title) ?? (work.get('title') as string),
    subtitle: pick('subtitle', rows.subtitle),
    authors: pick('authors', rows.authors) ?? [],
    narrators: pick('narrators', rows.narrators) ?? [],
    description: pick('description', rows.description),
    publisher: pick('publisher', rows.publisher),
    publishedDate: pick('publishedDate', rows.publishedDate),
    language: pick('language', rows.language),
    subjects: pick('subjects', []) ?? [],
    genres: pick('genres', []) ?? [],
    series: seriesValue,
    isbn: pick('isbn', rows.isbn),
    asin: pick('asin', rows.asin),
    issueNumber: pick('issueNumber', rows.issueNumber),
    volume: pick('volume', undefined),
    credits: pick('credits', rows.credits) ?? [],
    ageRating: pick('ageRating', undefined),
    ddc: pick('ddc', undefined),
    lcc: pick('lcc', undefined),
    rightToLeft: pick('rightToLeft', undefined),
    coverUrl: pick('coverUrl', undefined),
    chapters: pick('chapters', undefined),
    sources
  }
}

/** Keeps what the files said the first time something else is about to replace it. */
export async function rememberFileValues(workId: string) {
  if (await MetadataValue.count({ where: { entityType: 'work', entityId: workId, source: FILE_SOURCE } })) return
  const rows = fromRows(await loadWork(workId))
  for (const [field, value] of Object.entries(rows)) {
    if (value === undefined || value === null || (Array.isArray(value) && !value.length)) continue
    await MetadataValue.create({ entityType: 'work', entityId: workId, field, source: FILE_SOURCE, value })
  }
}

const contributor = (name: string) => findOrCreateContributor(name)

/**
 * Copies the effective details into the library rows the apps show (title, description, people,
 * series). Run after a match is applied or a field is edited.
 */
export async function materialise(workId: string, providerOrder: string[]) {
  await rememberFileValues(workId)
  const m = await effectiveBook(workId, providerOrder)
  const work = await loadWork(workId)
  work.set({ title: m.title.slice(0, 500), sortTitle: sortKey(m.title).slice(0, 500), subtitle: m.subtitle?.slice(0, 500) ?? null, description: m.description ?? null })
  if (m.language) work.set('language', m.language.slice(0, 35))
  await work.save()

  const editions = (work.get('editions') as Edition[]) ?? []
  for (const e of editions) {
    if (m.publisher) e.set('publisher', m.publisher.slice(0, 255))
    if (m.publishedDate) e.set('releaseDate', m.publishedDate.slice(0, 10))
    await e.save()
  }

  // People: replace the author list when it changed.
  const current = names((work.get('credits') as WorkContributor[]) ?? [], ['author', 'writer'])
  if (m.authors.length && m.authors.join('\u0000') !== current.join('\u0000')) {
    const role = editions.some((e) => e.get('format') === 'comic') ? 'writer' : 'author'
    await WorkContributor.destroy({ where: { workId, role: ['author', 'writer'] } })
    let position = 0
    for (const name of m.authors) await WorkContributor.create({ workId, contributorId: (await contributor(name)).get('id'), role, position: position++ })
  }
  const audio = editions.find((e) => e.get('format') === 'audiobook')
  if (audio && m.narrators.length) {
    const have = names((audio.get('credits') as EditionContributor[]) ?? [], ['narrator'])
    if (m.narrators.join('\u0000') !== have.join('\u0000')) {
      await EditionContributor.destroy({ where: { editionId: audio.get('id'), role: 'narrator' } })
      let position = 0
      for (const name of m.narrators) await EditionContributor.create({ editionId: audio.get('id'), contributorId: (await contributor(name)).get('id'), role: 'narrator', position: position++ })
    }
  }

  // Series: link the book when it has none, or update the position in the same series.
  if (m.series?.name) {
    const links = (work.get('seriesLinks') as WorkSeries[]) ?? []
    const same = links.find((l) => (l.get('series') as Series).get('name') === m.series!.name)
    if (same) {
      if (m.series.position && same.get('position') !== m.series.position) {
        same.set('position', m.series.position.slice(0, 20))
        await same.save()
      }
    } else if (!links.length) {
      const s = await findOrCreateSeries(m.series.name)
      await WorkSeries.create({ workId, seriesId: s.get('id'), position: m.series.position?.slice(0, 20) ?? null })
    }
  }
  return m
}

/** Saves a person's edits. A null or empty value clears the edit, going back to providers and files. */
export async function editBook(workId: string, changes: Partial<Record<EditableField, unknown>>, providerOrder: string[], by?: string, options: { onlySeries?: boolean } = {}) {
  await rememberFileValues(workId)
  return keepingBefore(workId, { kind: 'edit', by }, async () => {
    // The series given replaces the ones the book was in.
    if (options.onlySeries) await WorkSeries.destroy({ where: { workId } })
    return saveEdits(workId, changes, providerOrder)
  })
}

async function saveEdits(workId: string, changes: Partial<Record<EditableField, unknown>>, providerOrder: string[]) {
  for (const [field, value] of Object.entries(changes)) {
    if (!(EDITABLE as readonly string[]).includes(field)) throw new Error(`${field} can't be edited`)
    if (value === null || value === '' || (Array.isArray(value) && !value.length)) await clearOverride('work', workId, field)
    else await setOverride('work', workId, field, value)
  }
  return materialise(workId, providerOrder)
}

/** Stores a chosen match and shows it: the provider's values, its ids, then the rows the apps read. */
export async function applyMatch(workId: string, candidate: MetadataCandidate & { provider: string }, providerOrder: string[], by?: string) {
  await rememberFileValues(workId)
  return keepingBefore(workId, { kind: 'match', by, from: candidate.provider }, async () => {
    await applyCandidate(workId, candidate)
    return materialise(workId, providerOrder)
  })
}
