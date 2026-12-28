import { Op, type Sequelize } from 'sequelize'
import { addWork } from '../library/catalog.js'
import {
  Contributor,
  Edition,
  Follow,
  Holding,
  QualityProfile,
  Series,
  WantedItem,
  Work,
  WorkContributor,
  WorkSeries,
  type AcquireFormat
} from '../model/index.js'
import { PeriodicalIssue } from '../model/periodicals.js'
import { DEFAULT_RULES, normalise, type ProfileRules, type WantedBook } from './release.js'

export const today = () => new Date().toISOString().slice(0, 10)

const workInclude = [
  { model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
  { model: WorkSeries, as: 'seriesLinks', include: [{ model: Series, as: 'series' }] },
  { model: PeriodicalIssue, as: 'periodicalIssue' },
  { model: Edition, as: 'editions', include: [{ model: Holding, as: 'holdings' }] }
]

export async function loadWork(workId: string) {
  return Work.findByPk(workId, { include: workInclude })
}

/** What a release name should be compared with. */
export function bookOf(work: Work): WantedBook {
  const credits = ((work.get('credits') as WorkContributor[]) ?? []).slice().sort((a, b) => (a.get('position') as number) - (b.get('position') as number))
  const authors = credits.filter((c) => ['author', 'writer'].includes(c.get('role') as string)).map((c) => (c.get('contributor') as Contributor).get('name') as string)
  const link = ((work.get('seriesLinks') as WorkSeries[]) ?? [])[0]
  const dates = ((work.get('editions') as Edition[]) ?? []).map((e) => e.get('releaseDate') as string | null).filter(Boolean) as string[]
  const issue = work.get('periodicalIssue') as PeriodicalIssue | null | undefined
  return {
    title: work.get('title') as string,
    authors,
    series: link ? ((link.get('series') as Series).get('name') as string) : undefined,
    position: link ? ((link.get('position') as string) ?? undefined) : undefined,
    year: dates.length ? Number(dates.sort()[0].slice(0, 4)) : undefined,
    ...(issue && link ? { issue: { publication: (link.get('series') as Series).get('name') as string, date: issue.get('issueDate') as string, label: (issue.get('issueLabel') as string | null) ?? null } } : {})
  }
}

/** bookOf, with the other titles of its series and authors, for telling releases apart. */
export async function bookWithSiblings(work: Work): Promise<WantedBook> {
  const workId = work.get('id') as string
  const plain = bookOf(work)
  if (plain.issue) {
    const seriesId = (work.get('periodicalIssue') as PeriodicalIssue).get('seriesId')
    const follow = await Follow.findOne({ where: { kind: 'magazine', seriesId }, attributes: ['weekly'] })
    return { ...plain, issue: { ...plain.issue, weekly: !!follow?.get('weekly') } }
  }
  const seriesIds = ((work.get('seriesLinks') as WorkSeries[]) ?? []).map((l) => (l.get('series') as Series).get('id') as string)
  const authorIds = ((work.get('credits') as WorkContributor[]) ?? []).filter((c) => ['author', 'writer'].includes(c.get('role') as string)).map((c) => (c.get('contributor') as Contributor).get('id') as string)
  const ids = new Set<string>()
  if (seriesIds.length) for (const l of await WorkSeries.findAll({ where: { seriesId: seriesIds }, attributes: ['workId'], limit: 300 })) ids.add(l.get('workId') as string)
  if (authorIds.length) for (const c of await WorkContributor.findAll({ where: { contributorId: authorIds }, attributes: ['workId'], limit: 300 })) ids.add(c.get('workId') as string)
  ids.delete(workId)
  const book = plain
  const others = ids.size ? await Work.findAll({ where: { id: [...ids] }, attributes: ['title'] }) : []
  // The same title again is this book in another record, not a different one.
  return { ...book, siblings: [...new Set(others.map((w) => w.get('title') as string))].filter((t) => normalise(t) !== normalise(book.title)) }
}

/** True when the work already has a file-backed copy in this format. */
export function hasLocalCopy(work: Work, format: AcquireFormat) {
  return ((work.get('editions') as Edition[]) ?? []).some((e) => e.get('format') === format && ((e.get('holdings') as Holding[]) ?? []).some((h) => h.get('kind') === 'local'))
}

export async function profileRules(profileId: string | null | undefined, kind: AcquireFormat): Promise<{ id: string | null; name: string; rules: ProfileRules }> {
  const profile = profileId ? await QualityProfile.findByPk(profileId) : await QualityProfile.findOne({ where: { kind, isDefault: true } })
  if (profile) return { id: profile.get('id') as string, name: profile.get('name') as string, rules: { ...DEFAULT_RULES[kind], ...(profile.get('rules') as ProfileRules) } }
  return { id: null, name: 'Default', rules: DEFAULT_RULES[kind] }
}

export interface WantInput {
  workId: string
  format: AcquireFormat
  libraryId?: string | null
  profileId?: string | null
  releaseDate?: string | null
  followId?: string | null
  requestId?: string | null
}

/** Adds one format of a work to the wanted list (or returns the row already there). */
export async function want(input: WantInput) {
  const work = await loadWork(input.workId)
  if (!work) throw new Error('Book not found')
  const existing = await WantedItem.findOne({ where: { workId: input.workId, format: input.format } })
  const have = hasLocalCopy(work, input.format)
  const releaseDate = input.releaseDate ?? (existing?.get('releaseDate') as string | null) ?? null
  const status = have ? 'imported' : releaseDate && releaseDate > today() ? 'upcoming' : 'wanted'
  let row = existing
  if (row) {
    const fields: Record<string, unknown> = { releaseDate }
    for (const k of ['libraryId', 'profileId', 'followId', 'requestId'] as const) if (input[k]) fields[k] = input[k]
    // Asking again revives an ignored or finished item.
    if (['ignored', 'imported'].includes(row.get('status') as string)) Object.assign(fields, { status, failures: 0, nextSearchAt: null, preferId: null, holdHours: null, holdFrom: null })
    else if (row.get('status') === 'upcoming' && status === 'wanted') fields.status = status
    row.set(fields)
    await row.save()
  } else {
    row = await WantedItem.create({ ...input, releaseDate, status })
  }
  // A work with any copy at all stays a library book; only copy-less works are "wanted".
  const anyCopy = ((work.get('editions') as Edition[]) ?? []).some((e) => ((e.get('holdings') as Holding[]) ?? []).length > 0)
  work.set({ monitored: true, status: have || anyCopy ? 'available' : status === 'upcoming' ? 'upcoming' : 'wanted' })
  await work.save()
  return row
}

export interface BookFacts {
  title: string
  authors?: string[]
  isbn?: string
  series?: { name: string; position?: string }
  publishedDate?: string
  description?: string
  language?: string
  externalIds?: Record<string, string>
}

/** The catalogue's record of a book, by ISBN or by title and an author. Null when there is none. */
export async function findWork(sequelize: Sequelize, facts: BookFacts): Promise<Work | null> {
  if (facts.isbn) {
    const ed = await Edition.findOne({ where: { isbn: facts.isbn } })
    if (ed) return Work.findByPk(ed.get('workId') as string)
  }
  const wantedTitle = normalise(facts.title)
  const wantedAuthors = new Set((facts.authors ?? []).map(normalise))
  const titleWord = facts.title.split(/\s+/).find((w) => w.length > 3) ?? facts.title
  const like = sequelize.getDialect() === 'postgres' ? Op.iLike : Op.like
  const candidates = await Work.findAll({
    where: { title: { [like]: `%${titleWord.replace(/[%_]/g, '')}%` } },
    include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] }],
    limit: 200
  })
  for (const w of candidates) {
    if (normalise(w.get('title') as string) !== wantedTitle) continue
    const names = ((w.get('credits') as WorkContributor[]) ?? []).map((c) => normalise((c.get('contributor') as Contributor).get('name') as string))
    if (!wantedAuthors.size || !names.length || names.some((n) => wantedAuthors.has(n))) return w
  }
  return null
}

/** Finds a work by ISBN, or by title and an author; otherwise adds one (with no copies yet). */
export async function findOrCreateWork(sequelize: Sequelize, facts: BookFacts): Promise<{ work: Work; created: boolean }> {
  const found = await findWork(sequelize, facts)
  if (found) return { work: found, created: false }
  const work = await addWork(sequelize, {
    title: facts.title,
    description: facts.description,
    language: facts.language,
    externalIds: facts.externalIds,
    contributors: (facts.authors ?? []).filter(Boolean).map((name) => ({ name, role: 'author' as const })),
    series: facts.series?.name ? [facts.series] : []
  })
  return { work, created: true }
}

export async function wantedJson(w: WantedItem) {
  const work = await loadWork(w.get('workId') as string)
  const book = work ? bookOf(work) : null
  const second = await WantedItem.findOne({ where: { preferId: w.get('id') } })
  const first = w.get('preferId') ? await WantedItem.findByPk(w.get('preferId') as string) : null
  return {
    fallback: second ? { format: second.get('format'), hours: second.get('holdHours') } : null,
    after: first && first.get('status') !== 'ignored' ? { format: first.get('format'), hours: w.get('holdHours') } : null,
    id: w.get('id'),
    workId: w.get('workId'),
    format: w.get('format'),
    status: w.get('status'),
    releaseDate: w.get('releaseDate') ?? null,
    libraryId: w.get('libraryId') ?? null,
    profileId: w.get('profileId') ?? null,
    followId: w.get('followId') ?? null,
    requestId: w.get('requestId') ?? null,
    lastSearchedAt: w.get('lastSearchedAt') ?? null,
    searchCount: w.get('searchCount'),
    nextSearchAt: w.get('nextSearchAt') ?? null,
    magazine: !!book?.issue,
    title: book?.title ?? '(removed)',
    authors: book?.authors ?? [],
    series: book?.series ?? null,
    position: book?.position ?? null
  }
}
