import type { MetadataCandidate } from '@biblionox/sdk'
import { Op, type Sequelize } from 'sequelize'
import { addWork } from '../library/catalog.js'
import { matchBook } from '../library/match.js'
import { recordProvider } from '../library/metadata.js'
import { Edition, Holding, Library, Loan, MetadataValue, Room, Shelf, Work } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { copyFields, copyFieldsOf, type CopyFields } from './details.js'
import { isbn13to10, parseCode } from './isbn.js'

export async function physicalLibraryId(preferred?: string): Promise<string | null> {
  if (preferred) {
    const lib = await Library.findByPk(preferred)
    if (!lib) throw new Error('Library not found')
    return preferred
  }
  const lib = await Library.findOne({ where: { type: 'physical' }, order: [['createdAt', 'ASC']] })
  return (lib?.get('id') as string) ?? null
}

/** Editions that already carry this ISBN, in any format. */
async function editionsByIsbn(isbn13: string) {
  const isbn10 = isbn13to10(isbn13)
  return Edition.findAll({
    where: { isbn: { [Op.in]: isbn10 ? [isbn13, isbn10] : [isbn13] } },
    include: [{ model: Work, as: 'work' }, { model: Holding, as: 'holdings' }]
  })
}

export interface LookupResult {
  code: ReturnType<typeof parseCode>
  /** Works already in the library with this ISBN, and how many physical copies each has. */
  existing: { workId: string; title: string; format: string; physicalCopies: number }[]
  candidates: (MetadataCandidate & { provider: string })[]
  errors: { provider: string; error: string }[]
}

/** Looks up a scanned code: what we already own, and what metadata providers say. */
export async function lookupCode(host: PluginHost | undefined, raw: string, providerOrder: string[] = []): Promise<LookupResult> {
  const code = parseCode(raw)
  const result: LookupResult = { code, existing: [], candidates: [], errors: [] }
  if (code.kind !== 'isbn') return result
  for (const e of await editionsByIsbn(code.value)) {
    const work = e.get('work') as Work
    result.existing.push({
      workId: work.get('id') as string,
      title: work.get('title') as string,
      format: e.get('format') as string,
      physicalCopies: ((e.get('holdings') as Holding[]) ?? []).filter((h) => h.get('kind') === 'physical').length
    })
  }
  if (host) {
    const found = await matchBook(host, { isbn: code.value, kind: 'book' }, providerOrder)
    result.candidates = found.candidates
    result.errors = found.errors
  }
  return result
}

export interface AddCopyInput extends CopyFields {
  isbn?: string
  title?: string
  authors?: string[]
  publisher?: string
  releaseDate?: string
  pageCount?: number
  language?: string
  /** A provider candidate picked on the scan sheet; its fields fill anything not given. */
  candidate?: MetadataCandidate & { provider?: string }
  /** Attach to this work instead of matching by ISBN. */
  workId?: string
  libraryId?: string
  shelfId?: string | null
  condition?: string
}

async function shelfNames(shelfId: string | null | undefined) {
  if (!shelfId) return { shelfId: null, room: null, shelf: null }
  const shelf = await Shelf.findByPk(shelfId, { include: [{ model: Room, as: 'room' }] })
  if (!shelf) throw new Error('Shelf not found')
  return { shelfId, room: (shelf.get('room') as Room).get('name') as string, shelf: shelf.get('name') as string }
}

/**
 * Adds one physical copy. A second copy of a book we already have becomes another holding on the
 * same edition; a paper copy of a book we own as an ebook joins that work as a new edition.
 */
export async function addPhysicalCopy(sequelize: Sequelize, input: AddCopyInput, copyId?: string) {
  const isbn = input.isbn ? parseCode(input.isbn) : null
  if (input.isbn && isbn?.kind !== 'isbn') throw new Error('That is not a valid ISBN')
  const isbn13 = isbn?.value
  const c = input.candidate
  const libraryId = await physicalLibraryId(input.libraryId)
  const place = await shelfNames(input.shelfId)
  const holding = { ...(copyId ? { id: copyId } : {}), kind: 'physical' as const, libraryId: libraryId ?? undefined, condition: input.condition, ...copyFields(input as Record<string, unknown>), ...place }

  return sequelize.transaction(async (transaction) => {
    let workId = input.workId
    if (isbn13 && !workId) {
      const editions = await editionsByIsbn(isbn13)
      const paper = editions.find((e) => e.get('format') === 'physical')
      if (paper) {
        const h = await Holding.create({ ...holding, editionId: paper.get('id') }, { transaction })
        return { workId: paper.get('workId') as string, editionId: paper.get('id') as string, holdingId: h.get('id') as string, newWork: false }
      }
      workId = editions[0]?.get('workId') as string | undefined
    }
    const edition = {
      format: 'physical' as const,
      isbn: isbn13,
      publisher: input.publisher ?? c?.publisher,
      releaseDate: (input.releaseDate ?? c?.publishedDate)?.slice(0, 10),
      pageCount: input.pageCount,
      language: input.language ?? c?.language
    }
    if (workId) {
      if (!(await Work.findByPk(workId, { transaction }))) throw new Error('Work not found')
      const e = await Edition.create({ ...edition, workId }, { transaction })
      const h = await Holding.create({ ...holding, editionId: e.get('id') }, { transaction })
      return { workId, editionId: e.get('id') as string, holdingId: h.get('id') as string, newWork: false }
    }
    const title = input.title ?? c?.title
    if (!title) throw new Error('A title is needed')
    const authors = input.authors ?? c?.authors ?? []
    const work = await addWork(
      sequelize,
      {
        title,
        subtitle: c?.subtitle,
        description: c?.description,
        language: edition.language,
        contributors: authors.map((name) => ({ name, role: 'author' as const })),
        series: c?.series,
        editions: [{ ...edition, holdings: [{ ...holding, shelfId: holding.shelfId ?? undefined, room: holding.room ?? undefined, shelf: holding.shelf ?? undefined }] }]
      },
      transaction
    )
    const id = work.get('id') as string
    if (c?.provider) {
      for (const field of ['description', 'coverUrl', 'subjects', 'publisher', 'publishedDate', 'ddc', 'lcc'] as const) {
        if (c[field] !== undefined) await recordProvider('work', id, c.provider, field, c[field])
      }
    }
    const e = await Edition.findOne({ where: { workId: id }, include: [{ model: Holding, as: 'holdings' }], transaction })
    return {
      workId: id,
      editionId: e!.get('id') as string,
      holdingId: ((e!.get('holdings') as Holding[])[0]).get('id') as string,
      newWork: true
    }
  })
}

/**
 * Takes back a copy added by mistake, and with it the edition and the book the same add made, so
 * nothing empty is left behind. A book or edition that was there before stays.
 */
export async function undoPhysicalCopy(sequelize: Sequelize, holdingId: string) {
  return sequelize.transaction(async (transaction) => {
    const h = await Holding.findByPk(holdingId, { transaction })
    if (!h || h.get('kind') !== 'physical') return false
    if (await Loan.count({ where: { holdingId }, transaction })) throw new Error('This copy has been lent, so it is not a fresh scan to undo')
    const edition = await Edition.findByPk(h.get('editionId') as string, { transaction })
    const added = +new Date(h.get('createdAt') as Date)
    const madeWith = (row: { get(k: string): unknown } | null) => !!row && Math.abs(added - +new Date(row.get('createdAt') as Date)) < 30_000
    await h.destroy({ transaction })
    if (!edition || !madeWith(edition) || (await Holding.count({ where: { editionId: edition.get('id') as string }, transaction }))) return true
    const workId = edition.get('workId') as string
    await edition.destroy({ transaction })
    const work = await Work.findByPk(workId, { transaction })
    if (!work || !madeWith(work) || (await Edition.count({ where: { workId }, transaction }))) return true
    await MetadataValue.destroy({ where: { entityType: 'work', entityId: workId }, transaction })
    await work.destroy({ transaction })
    return true
  })
}

/** Puts a copy on a shelf (or takes it off with null). */
export async function shelveCopy(holdingId: string, shelfId: string | null) {
  const h = await Holding.findByPk(holdingId)
  if (!h || h.get('kind') !== 'physical') throw new Error('Physical copy not found')
  h.set(await shelfNames(shelfId))
  return h.save()
}

/** Keeps the readable room and shelf names on copies in step after a rename. */
export async function refreshShelfNames(shelfId: string) {
  const names = await shelfNames(shelfId)
  await Holding.update({ room: names.room, shelf: names.shelf }, { where: { shelfId } })
}

export async function deleteShelf(shelfId: string) {
  await Holding.update({ shelfId: null, room: null, shelf: null }, { where: { shelfId } })
  await Shelf.destroy({ where: { id: shelfId } })
}

export async function deleteRoom(roomId: string) {
  const shelves = await Shelf.findAll({ where: { roomId } })
  for (const s of shelves) await deleteShelf(s.get('id') as string)
  await Room.destroy({ where: { id: roomId } })
}

/** A copy with what's needed for its page and its label. */
export async function copyDetails(holdingId: string) {
  const h = await Holding.findByPk(holdingId, {
    include: [
      { model: Edition, as: 'edition', include: [{ model: Work, as: 'work' }] },
      { model: Loan, as: 'loans' }
    ]
  })
  if (!h || h.get('kind') !== 'physical') return null
  const edition = h.get('edition') as Edition
  const work = edition.get('work') as Work
  const loans = ((h.get('loans') as Loan[]) ?? []).sort((a, b) => +new Date(b.get('outAt') as Date) - +new Date(a.get('outAt') as Date))
  const open = loans.find((l) => !l.get('returnedAt'))
  return {
    id: h.get('id') as string,
    workId: work.get('id') as string,
    title: work.get('title') as string,
    isbn: edition.get('isbn') as string | null,
    shelfId: h.get('shelfId') as string | null,
    room: h.get('room') as string | null,
    shelf: h.get('shelf') as string | null,
    condition: h.get('condition') as string | null,
    ddc: work.get('ddc') as string | null,
    lcc: work.get('lcc') as string | null,
    ...copyFieldsOf(h),
    loan: open ? loanJson(open) : null,
    history: loans.map(loanJson)
  }
}

export const loanJson = (l: Loan) => ({
  id: l.get('id'),
  holdingId: l.get('holdingId'),
  borrower: l.get('borrower'),
  contact: l.get('contact'),
  outAt: l.get('outAt'),
  dueAt: l.get('dueAt'),
  returnedAt: l.get('returnedAt'),
  note: l.get('note')
})
