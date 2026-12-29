import type { MetadataCandidate, MetadataQuery } from '@biblionox/sdk'
import type { Sequelize } from 'sequelize'
import { Contributor, Edition, Follow, Holding, Series, WantedItem, Work, type AcquireFormat } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { findIssues, magazineLibrary } from './magazines.js'
import { COMPANION, normalise } from './release.js'
import { findOrCreateWork, findWork, hasLocalCopy, loadWork, profileRules, want, type BookFacts } from './wanted.js'

export interface FollowInput {
  kind: 'author' | 'series' | 'magazine'
  name: string
  /** A magazine out more than once a month. */
  weekly?: boolean
  libraryId?: string | null
  formats?: AcquireFormat[]
  /** Profile id per format. */
  profileIds?: Partial<Record<AcquireFormat, string>>
  /** Only books released on or after this date (YYYY-MM-DD). Leave out to want the back catalogue too. */
  since?: string | null
  createdBy?: string
}

export async function createFollow(input: FollowInput) {
  const name = input.name?.trim()
  if (!name) throw new Error('A name is needed')
  if (!['author', 'series', 'magazine'].includes(input.kind)) throw new Error('Follow an author, a series or a magazine')
  const magazine = input.kind === 'magazine'
  const formats: AcquireFormat[] = magazine ? ['ebook'] : input.formats?.length ? input.formats : ['ebook']
  if (!formats.every((f) => ['ebook', 'audiobook', 'comic'].includes(f))) throw new Error('Formats must be ebook, audiobook or comic')
  if (input.since && !/^\d{4}-\d{2}-\d{2}$/.test(input.since)) throw new Error('The start date must look like 2026-01-31')
  const existing = await Follow.findOne({ where: { kind: input.kind, name } })
  if (existing) return existing
  const library = magazine ? await magazineLibrary(input.libraryId) : null
  if (magazine && !library) throw new Error('Magazines need a periodicals library with a folder')
  const contributor = input.kind === 'author' ? await Contributor.findOne({ where: { name } }) : null
  const series = input.kind === 'series' ? await Series.findOne({ where: { name } }) : null
  return Follow.create({
    kind: input.kind,
    name,
    contributorId: contributor?.get('id') ?? null,
    seriesId: series?.get('id') ?? null,
    libraryId: library?.get('id') ?? input.libraryId ?? null,
    weekly: magazine && !!input.weekly,
    formats,
    profileIds: input.profileIds ?? {},
    since: input.since ?? null,
    createdBy: input.createdBy ?? null
  })
}

/** "2026", "2026-03" and "2026-03-14" all become a full date. */
export function fullDate(d?: string): string | null {
  if (!d) return null
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(d)
  if (!m) return null
  return `${m[1]}-${m[2] ?? '01'}-${m[3] ?? '01'}`
}

function belongs(c: MetadataCandidate, kind: 'author' | 'series', name: string) {
  const n = normalise(name)
  if (kind === 'author') return (c.authors ?? []).some((a) => normalise(a) === n)
  return (c.series ?? []).some((s) => normalise(s.name) === n)
}

export type OtherReason = 'companion' | 'bundle' | 'adaptation' | 'language' | 'duplicate' | 'edition'

/** A listing kept off the wanted list, with what is needed to want it after all. */
export interface OtherListing extends BookFacts {
  key: string
  reason: OtherReason
}

const MAX_OTHERS = 200
// Narrower than the release check: a book of short stories may well call itself a collection.
const SETS = /\b(box(?:ed)?[ -]?set|omnibus|complete (?:\w+ )?(?:series|saga)|(?:books|vols?|volumes) ?#?\d+ ?(?:-|–|to|&) ?#?\d+|\d+[ -]books? (?:collection|set|bundle)|(?:book|series) (?:bundle|collection)|(?:trilogy|duology|quartet) (?:set|collection)|complete (?:trilogy|duology|quartet))\b/i
const ABOUT = /\b(summary|study guide|workbook|teacher['’]?s guide|reader['’]?s guide|graded reader)\b/i
const SUMMARISERS = /\b(sparknotes|cliffs ?notes|bookrags|instaread|supersummary|blinkist|quickread)\b/i
const ADAPTED = /\b(graphic novel|manga|comic (?:book|adaptation)|the comic|illustrated adaptation|young readers['’]? edition|adapted (?:for|from|by)|screenplay|dramati[sz](?:ed|ation))\b/i

const LANGUAGE_CODES: Record<string, string> = {
  eng: 'en', english: 'en', ger: 'de', deu: 'de', german: 'de', fre: 'fr', fra: 'fr', french: 'fr', spa: 'es', spanish: 'es', ita: 'it', italian: 'it',
  dut: 'nl', nld: 'nl', dutch: 'nl', por: 'pt', portuguese: 'pt', rus: 'ru', russian: 'ru', jpn: 'ja', japanese: 'ja', pol: 'pl', polish: 'pl', swe: 'sv', swedish: 'sv'
}
const languageCode = (l?: string) => {
  const base = l?.toLowerCase().split(/[-_]/)[0] ?? ''
  return LANGUAGE_CODES[base] ?? (base.length === 2 ? base : null)
}

const fullTitle = (c: { title: string; subtitle?: string }) => (c.subtitle ? `${c.title}: ${c.subtitle}` : c.title)
/** The title without what only marks an edition, so "The Glass Tide: A Novel" is "Glass Tide". */
const listingKey = (title: string) =>
  normalise(
    title
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(/[:–—-] *(?:a novel|a novella|(?:\d+(?:st|nd|rd|th) )?(?:anniversary|special|revised|deluxe|illustrated|collector['’]?s) edition) *$/i, '')
  ).replace(/^(the|a|an) /, '')

/**
 * Sorts what the providers list into books to want and the rest. "have" holds the titles already
 * owned or wanted: another listing of one of them is a second listing.
 */
export function setAside(found: MetadataCandidate[], options: { comics: boolean; languages: string[]; have: string[] }) {
  const main: MetadataCandidate[] = []
  const other: { title: string; reason: OtherReason; candidate: MetadataCandidate }[] = []
  const have = new Set(options.have.map(listingKey))
  const reason = (c: MetadataCandidate): OtherReason | null => {
    const title = fullTitle(c)
    if (ABOUT.test(title) || COMPANION.test(title) || SUMMARISERS.test(`${title} ${c.publisher ?? ''}`)) return 'companion'
    if (SETS.test(title)) return 'bundle'
    if (!options.comics && (ADAPTED.test(title) || (c.subjects ?? []).some((s) => /graphic novels?/i.test(s)))) return 'adaptation'
    const language = languageCode(c.language)
    if (language && options.languages.length && !options.languages.includes(language)) return 'language'
    return null
  }
  // Shortest first: the plain title is kept and "Title: Subtitle" counts as its second listing.
  for (const c of [...found].sort((a, b) => fullTitle(a).length - fullTitle(b).length)) {
    const why = reason(c)
    const key = listingKey(fullTitle(c))
    const bare = listingKey(fullTitle(c).split(':')[0])
    const why2 = why ?? (have.has(key) || (bare !== key && main.some((m) => listingKey(fullTitle(m)) === bare)) ? 'duplicate' : null)
    if (why2) other.push({ title: c.title, reason: why2, candidate: c })
    else {
      main.push(c)
      have.add(key)
    }
  }
  return { main, other }
}

const factsOf = (c: MetadataCandidate, series: BookFacts['series']): BookFacts => ({
  title: c.title,
  authors: c.authors,
  isbn: c.isbn,
  series,
  publishedDate: fullDate(c.publishedDate) ?? undefined,
  description: c.description?.slice(0, 2000),
  language: c.language,
  externalIds: c.externalIds
})

/** Owned or wanted already: such a book is never set aside. */
async function taken(work: Work) {
  if (await WantedItem.count({ where: { workId: work.get('id') } })) return true
  return !!(await Holding.count({ include: [{ model: Edition, as: 'edition', where: { workId: work.get('id') }, required: true }] }))
}

/**
 * A book someone stopped wanting stays stopped. One stopped only because its follow or request
 * went away may be wanted again.
 */
async function stopped(workId: string, format: AcquireFormat) {
  const row = await WantedItem.findOne({ where: { workId, format } })
  if (row?.get('status') !== 'ignored' || row.get('requestId')) return false
  const followId = row.get('followId') as string | null
  return !followId || !!(await Follow.count({ where: { id: followId } }))
}

/**
 * Asks the metadata providers for everything by the author (or in the series), adds the books
 * the library doesn't have yet, and wants each followed format. Returns the wanted items that
 * are ready to search for now.
 */
export async function refreshFollow(sequelize: Sequelize, host: PluginHost, followId: string, providerOrder: string[]) {
  const follow = await Follow.findByPk(followId)
  if (!follow) throw new Error('Follow not found')
  if (follow.get('kind') === 'magazine') return refreshMagazine(sequelize, host, follow)
  const kind = follow.get('kind') as 'author' | 'series'
  const name = follow.get('name') as string
  const enabled = await host.providers('metadata-provider')
  const order = [...providerOrder.filter((p) => enabled.includes(p)), ...enabled.filter((p) => !providerOrder.includes(p))]
  const query: MetadataQuery = kind === 'author' ? { author: name } : { title: name }
  const found = new Map<string, MetadataCandidate>()
  for (const id of order) {
    let list: MetadataCandidate[]
    try {
      list = await host.invoke<MetadataCandidate[]>(id, 'metadata-provider', 'search', [query])
    } catch {
      continue
    }
    for (const c of list ?? []) {
      if (!c.title || !belongs(c, kind, name)) continue
      const key = normalise(c.title)
      const prev = found.get(key)
      // The first provider in the order wins; later ones fill in gaps such as a release date.
      found.set(key, prev ? { ...c, ...prev, publishedDate: prev.publishedDate ?? c.publishedDate } : c)
    }
  }

  const since = follow.get('since') as string | null
  const formats = follow.get('formats') as AcquireFormat[]
  const profiles = (follow.get('profileIds') as Partial<Record<AcquireFormat, string>>) ?? {}
  const seriesOf = (c: MetadataCandidate) => (kind === 'series' ? (c.series?.find((s) => normalise(s.name) === normalise(name)) ?? { name }) : c.series?.[0])

  const mine: MetadataCandidate[] = []
  const fresh: MetadataCandidate[] = []
  for (const c of found.values()) {
    const date = fullDate(c.publishedDate)
    if (since && (!date || date < since)) continue
    const work = await findWork(sequelize, factsOf(c, seriesOf(c)))
    if (work && (await taken(work))) mine.push(c)
    else fresh.push(c)
  }
  const languages = new Set<string>()
  for (const format of formats) for (const l of (await profileRules(profiles[format], format)).rules.languages ?? []) languages.add(l)
  const { main, other } = setAside(fresh, { comics: formats.includes('comic'), languages: [...languages], have: mine.map(fullTitle) })

  const ready: string[] = []
  let added = 0
  for (const c of [...mine, ...main]) {
    const { work, created } = await findOrCreateWork(sequelize, factsOf(c, seriesOf(c)))
    if (created) added++
    ready.push(...(await wantFollowed(follow, work.get('id') as string, fullDate(c.publishedDate))))
  }
  follow.set(
    'others',
    other.slice(0, MAX_OTHERS).map(({ candidate: c, reason }): OtherListing => ({ ...factsOf(c, seriesOf(c)), title: fullTitle(c), description: undefined, key: normalise(c.title).slice(0, 200), reason }))
  )
  follow.set('lastCheckedAt', new Date())
  await follow.save()
  return { found: found.size, added, ready }
}

/** Looks for issues of a followed magazine that are out, and wants the ones not here yet. */
async function refreshMagazine(sequelize: Sequelize, host: PluginHost, follow: Follow) {
  const { found, added, workIds, others } = await findIssues(sequelize, host, follow)
  const ready: string[] = []
  // No release date: these are out already, whatever date is on the cover.
  for (const workId of workIds) ready.push(...(await wantFollowed(follow, workId, null)))
  const followed = new Set((await Follow.findAll({ where: { kind: 'magazine' }, attributes: ['name'] })).map((f) => normalise(f.get('name') as string)))
  follow.set('others', others.filter((o) => !followed.has(o.key)).slice(0, MAX_OTHERS).map((o): OtherListing => ({ ...o, reason: 'edition' })))
  follow.set('lastCheckedAt', new Date())
  await follow.save()
  return { found, added, ready }
}

/** Wants each format a follow asks for. Returns the wanted items ready to search for now. */
async function wantFollowed(follow: Follow, workId: string, releaseDate: string | null) {
  const profiles = (follow.get('profileIds') as Partial<Record<AcquireFormat, string>>) ?? {}
  const loaded = await loadWork(workId)
  const ready: string[] = []
  for (const format of follow.get('formats') as AcquireFormat[]) {
    if ((loaded && hasLocalCopy(loaded, format)) || (await stopped(workId, format))) continue
    const row = await want({ workId, format, libraryId: follow.get('libraryId') as string | null, profileId: profiles[format] ?? null, releaseDate, followId: follow.get('id') as string })
    if (row.get('status') === 'wanted') ready.push(row.get('id') as string)
  }
  return ready
}

/** Follows a magazine with a similar name that turned up beside a followed one. */
export async function followEdition(follow: Follow, key: string, createdBy: string) {
  const others = (follow.get('others') as OtherListing[]) ?? []
  const listing = others.find((o) => o.key === key)
  if (!listing) throw new Error('That magazine is no longer on the list')
  const added = await createFollow({
    kind: 'magazine',
    name: listing.title,
    libraryId: follow.get('libraryId') as string | null,
    profileIds: follow.get('profileIds') as FollowInput['profileIds'],
    since: follow.get('since') as string | null,
    weekly: !!follow.get('weekly'),
    createdBy
  })
  follow.set('others', others.filter((o) => o.key !== key))
  await follow.save()
  return added
}

/** Wants a listing that was set aside, on a person's say-so. */
export async function wantOther(sequelize: Sequelize, followId: string, key: string) {
  const follow = await Follow.findByPk(followId)
  if (!follow) throw new Error('Follow not found')
  const others = (follow.get('others') as OtherListing[]) ?? []
  const listing = others.find((o) => o.key === key)
  if (!listing) throw new Error('That book is no longer on the list')
  const { work } = await findOrCreateWork(sequelize, listing)
  const ready = await wantFollowed(follow, work.get('id') as string, listing.publishedDate ?? null)
  follow.set('others', others.filter((o) => o.key !== key))
  await follow.save()
  return ready
}

/** "others" names books no library holds, so only accounts with no age or tag limits get them. */
export async function followJson(f: Follow, showOthers = true) {
  return {
    others: showOthers ? ((f.get('others') as OtherListing[] | null) ?? []).map((o) => ({ key: o.key, title: o.title, authors: o.authors ?? [], reason: o.reason })) : [],
    id: f.get('id'),
    kind: f.get('kind'),
    name: f.get('name'),
    libraryId: f.get('libraryId') ?? null,
    formats: f.get('formats'),
    profileIds: f.get('profileIds'),
    since: f.get('since') ?? null,
    weekly: !!f.get('weekly'),
    lastCheckedAt: f.get('lastCheckedAt') ?? null,
    createdAt: f.get('createdAt')
  }
}
