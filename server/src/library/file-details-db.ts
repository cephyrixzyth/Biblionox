import { Op } from 'sequelize'
import { Contributor, Edition, EditionContributor, File, Holding, ImportMap, InboxItem, MetadataValue, Series, Work, WorkContributor, WorkSeries } from '../model/index.js'
import { FILE_SOURCE, fromRows, rememberFileValues, storedValues } from './book-metadata.js'
import { sortKey } from './catalog.js'
import type { FileDetails } from './file-details.js'
import { recordSource, USER_SOURCE } from './metadata.js'
import { findOrCreateContributor, findOrCreateSeries } from './people.js'
import { syncClasses } from './classification.js'
import { syncGenres } from './genres.js'
import { addWorkTags } from './tags.js'
import { loadWork } from './work-query.js'

/** What the scan took a book's details to be before it looked inside the file. */
export interface NameGuess {
  title: string
  authors: string[]
  series?: string
  position?: string
  description?: string
  language?: string
  from: 'sidecar' | 'filename'
}

const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)
const plain = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).join('\u0000') : String(v ?? '').trim())
const same = (a: unknown, b: unknown) => plain(a) === plain(b)

/**
 * For a book the scan just added: keeps what its file said under the "file" source. That covers
 * the details with no column of their own (subjects, genres, reading direction), and the rest so
 * a later match or edit can still fall back to them.
 */
export async function keepFileDetails(workId: string, shown: { title: string; authors: string[]; series?: string; position?: string; description?: string; language?: string; publisher?: string; isbn?: string }, details: FileDetails) {
  const values: Record<string, unknown> = {
    title: shown.title,
    authors: shown.authors,
    description: shown.description,
    language: shown.language,
    publisher: shown.publisher,
    publishedDate: details.publishedDate,
    isbn: shown.isbn,
    asin: details.asin,
    narrators: details.narrators,
    series: shown.series ? { name: shown.series, position: shown.position } : undefined,
    issueNumber: shown.series ? shown.position : undefined,
    subjects: details.subjects,
    genres: details.genres,
    ddc: details.ddc,
    lcc: details.lcc,
    rightToLeft: details.rightToLeft
  }
  const rows = Object.entries(values)
    .filter(([, value]) => !empty(value))
    .map(([field, value]) => ({ entityType: 'work', entityId: workId, field, source: FILE_SOURCE, value }))
  await MetadataValue.bulkCreate(rows)
  if (details.genres?.length) await syncGenres(workId)
  if (details.ddc || details.lcc) await syncClasses(workId)
  // Per-person tag limits go by these.
  await addWorkTags(workId, [...(details.subjects ?? []), ...(details.genres ?? [])])
}

/**
 * Whether a book's details were chosen when it was added, and not guessed by a scan: someone
 * reviewed it in the inbox, it was asked for by title and downloaded, or it came from another
 * library. The app names such a book's file after those details, so its name matching them says
 * nothing about where they came from.
 */
async function wasNamed(workId: string, holdingId: string): Promise<boolean> {
  if (await InboxItem.count({ where: { workId } })) return true
  if (await ImportMap.count({ where: { [Op.or]: [{ targetType: 'work', targetId: workId }, { targetType: 'holding', targetId: holdingId }] } })) return true
  // A scan leaves a file's time empty; downloads, store titles and free books are filed with one.
  const filed = await File.findOne({
    attributes: ['id'],
    where: { mtime: { [Op.ne]: null } },
    include: [{ model: Holding, as: 'holding', attributes: [], required: true, include: [{ model: Edition, as: 'edition', attributes: [], required: true, where: { workId } }] }]
  })
  return !!filed
}

/**
 * Brings a book that is already in the library in line with what its file says. A detail is
 * replaced only while nobody has had a say in it: it has no edit and no match from a metadata
 * source, and it still reads as the scan left it (the guess from the file's name, or what the
 * file said the last time it was read). Empty details are filled in. Returns whether the book changed.
 */
export async function applyFileDetails(file: { holdingId: string }, details: FileDetails, guess: NameGuess, previous: FileDetails | null): Promise<boolean> {
  const holding = await Holding.findByPk(file.holdingId, { attributes: ['id', 'editionId'] })
  const edition = holding ? await Edition.findByPk(holding.get('editionId') as string) : null
  if (!edition) return false
  const workId = edition.get('workId') as string
  const work = await loadWork(workId)
  const rows = fromRows(work)
  const stored = await storedValues(workId)
  const decided = (field: string) => [...(stored.get(field)?.keys() ?? [])].some((s) => s === USER_SOURCE || s.startsWith('provider:'))
  // A sidecar's word is not a guess: only what the file itself said before may be replaced then.
  const fromName = guess.from === 'filename' && !(await wasNamed(workId, file.holdingId))
  const open = (field: string, current: unknown, guessed: unknown, before: unknown) =>
    !decided(field) && (empty(current) || (fromName && !empty(guessed) && same(current, guessed)) || (!empty(before) && same(current, before)))

  const fileValues: Record<string, unknown> = {}
  const steps: (() => Promise<unknown>)[] = []

  if (details.title && !same(rows.title, details.title) && open('title', rows.title, guess.title, previous?.title)) {
    fileValues.title = details.title
    work.set({ title: details.title.slice(0, 500), sortTitle: sortKey(details.title).slice(0, 500) })
  }
  if (details.description && !same(rows.description, details.description) && open('description', rows.description, guess.description, previous?.description)) {
    fileValues.description = details.description
    work.set('description', details.description)
  }
  if (details.language && !same(work.get('language'), details.language) && open('language', work.get('language'), guess.language, previous?.language)) {
    fileValues.language = details.language
    work.set('language', details.language.slice(0, 35))
  }
  if (details.authors?.length && !same(rows.authors, details.authors) && open('authors', rows.authors, guess.authors, previous?.authors)) {
    fileValues.authors = details.authors
    const role = edition.get('format') === 'comic' ? 'writer' : 'author'
    steps.push(async () => {
      await WorkContributor.destroy({ where: { workId, role: ['author', 'writer'] } })
      for (const [position, name] of details.authors!.entries()) await WorkContributor.create({ workId, contributorId: (await findOrCreateContributor(name)).get('id'), role, position })
    })
  }

  // Publisher, date and ISBN belong to this copy's edition.
  const editionFields: [keyof FileDetails & string, string, string | undefined, number][] = [
    ['publisher', 'publisher', details.publisher, 255],
    ['publishedDate', 'releaseDate', details.publishedDate, 10],
    ['isbn', 'isbn', details.isbn, 20],
    ['asin', 'asin', details.asin, 20]
  ]
  for (const [field, column, value, max] of editionFields) {
    const current = edition.get(column)
    if (!value || same(current, value) || !open(field, current, undefined, previous?.[field])) continue
    edition.set(column, value.slice(0, max))
    if (empty(rows[field as 'publisher']) || same(rows[field as 'publisher'], current)) fileValues[field] = value
  }

  // Who reads it aloud, when nobody is named yet.
  if (details.narrators?.length && !rows.narrators?.length && !decided('narrators')) {
    fileValues.narrators = details.narrators
    steps.push(async () => {
      for (const [position, name] of details.narrators!.entries()) await EditionContributor.create({ editionId: edition.get('id'), contributorId: (await findOrCreateContributor(name)).get('id'), role: 'narrator', position })
    })
  }

  if (details.series && !decided('series')) {
    const links = ((work.get('seriesLinks') as WorkSeries[]) ?? []).map((link) => ({ link, name: (link.get('series') as Series).get('name') as string, position: (link.get('position') as string | null) ?? undefined }))
    const position = details.position?.slice(0, 20)
    const add = async () => WorkSeries.create({ workId, seriesId: (await findOrCreateSeries(details.series!)).get('id'), position: position ?? null })
    const kept = links.find((l) => same(l.name, details.series))
    if (kept) {
      if (position && !same(kept.position, position) && (empty(kept.position) || (fromName && same(kept.position, guess.position)) || (previous?.position && same(kept.position, previous.position)))) {
        steps.push(() => kept.link.update({ position }))
        fileValues.series = { name: details.series, position }
      }
    } else if (!links.length) {
      steps.push(add)
      fileValues.series = { name: details.series, position }
    } else if (links.length === 1 && ((fromName && guess.series && same(links[0].name, guess.series)) || (previous?.series && same(links[0].name, previous.series)))) {
      // The one series it sits in came from the name or from the file as it was: move it.
      steps.push(async () => {
        await links[0].link.destroy()
        await add()
      })
      fileValues.series = { name: details.series, position }
    }
    if (fileValues.series && position) fileValues.issueNumber = position
  }

  // A comic's artists and other credits are added when the book has none of its own yet.
  const credits = (work.get('credits') as WorkContributor[]) ?? []
  if (details.credits?.length && !decided('credits') && !credits.some((c) => !['author', 'writer', 'narrator'].includes(c.get('role') as string))) {
    steps.push(async () => {
      let position = credits.length + (details.authors?.length ?? 0)
      for (const c of details.credits!) await WorkContributor.create({ workId, contributorId: ((await findOrCreateContributor(c.name)) as Contributor).get('id'), role: c.role, position: position++ })
    })
  }

  // Kept as the file's word without touching what is shown: details with no column of their own,
  // and those an edit or a match has decided, so clearing the edit falls back to the file as it is now.
  const extras: Record<string, unknown> = {}
  const word: Record<string, unknown> = { subjects: details.subjects, genres: details.genres, ddc: details.ddc, lcc: details.lcc, rightToLeft: details.rightToLeft }
  for (const field of ['title', 'authors', 'description', 'language', 'publisher', 'publishedDate', 'isbn', 'asin', 'narrators'] as const) if (decided(field)) word[field] = details[field]
  if (decided('series') && details.series) word.series = { name: details.series, position: details.position }
  for (const [field, value] of Object.entries(word)) {
    if (!empty(value) && JSON.stringify(stored.get(field)?.get(FILE_SOURCE) ?? null) !== JSON.stringify(value)) extras[field] = value
  }

  const changed = !!work.changed() || !!edition.changed() || steps.length > 0
  if (!changed && !Object.keys(extras).length) return false
  // What the book said before goes on record first, so details this pass leaves alone keep their fallback.
  await rememberFileValues(workId)
  for (const step of steps) await step()
  if (edition.changed()) await edition.save()
  if (changed) {
    // The book changed even when only its people or series did: covers, search and syncing apps go by this time.
    if (work.changed()) await work.save()
    else await Work.update({ updatedAt: new Date() }, { where: { id: workId }, silent: false })
  }
  for (const [field, value] of Object.entries({ ...fileValues, ...extras })) await recordSource('work', workId, FILE_SOURCE, field, value)
  return changed
}
