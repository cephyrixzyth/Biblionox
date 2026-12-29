import express, { type Request, type Router } from 'express'
import { Op } from 'sequelize'
import { canSeeHolding, filterVisibleWorkIds, holdingAllowed, requestAccess, type Access } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { lend, returnLoan } from '../library/loans.js'
import { providerOrder } from '../library/providers.js'
import { Contributor, Edition, Holding, Loan, Room, Shelf, Work, WorkContributor } from '../model/index.js'
import {
  addPhysicalCopy,
  copyDetails,
  deleteRoom,
  deleteShelf,
  loanJson,
  lookupCode,
  refreshShelfNames,
  shelveCopy,
  undoPhysicalCopy
} from '../physical/catalogue.js'
import { parseCode } from '../physical/isbn.js'
import { booksInPhoto } from '../physical/shelf-photo.js'
import { aiConfig, completer } from '../reading/ai.js'
import { compareShelf } from '../physical/stocktake.js'
import { labelSheet, labelSvg } from '../physical/labels.js'
import { importPhysicalCsv, physicalCsv, previewPhysicalCsv } from '../physical/csv.js'
import { copyFields, copyFieldsOf } from '../physical/details.js'
import { spending } from '../physical/spending.js'
import { boughtInPrint, copyPages, logPage, pageFromPhoto, printWishlist, setWantPrint, tesseractPath } from '../physical/progress.js'
import { latestEvents } from '../library/progress.js'
import type { V2Services } from './v2.js'
import { adminOnly, memberOnly, publicUrl, wrap } from './util.js'
import { UUID } from '../ids.js'

const roomJson = (r: Room) => ({
  id: r.get('id'),
  name: r.get('name'),
  note: r.get('note'),
  position: r.get('position'),
  shelves: ((r.get('shelves') as Shelf[]) ?? [])
    .map((s) => ({ id: s.get('id'), name: s.get('name'), note: s.get('note'), position: s.get('position') as number }))
    .sort((a, b) => a.position - b.position)
})

async function copiesWhere(where: Record<string | symbol, unknown>, access?: Access, limit = 5000) {
  let holdings = await Holding.findAll({
    where: { kind: 'physical', ...where },
    include: [{ model: Edition, as: 'edition', include: [{ model: Work, as: 'work', attributes: ['id', 'title', 'sortTitle', 'ddc', 'lcc'] }] }],
    limit
  })
  // Copies in libraries, or of books, this person can't see are left out.
  if (access && !access.unrestricted) {
    const ok = new Set(await filterVisibleWorkIds(access, [...new Set(holdings.map((h) => (h.get('edition') as Edition).get('workId') as string))]))
    holdings = holdings.filter((h) => holdingAllowed(access, h.get('libraryId') as string | null) && ok.has((h.get('edition') as Edition).get('workId') as string))
  }
  const open = new Map(
    (await Loan.findAll({ where: { returnedAt: null, holdingId: { [Op.in]: holdings.map((h) => h.get('id') as string) } } })).map((l) => [l.get('holdingId') as string, l])
  )
  return holdings
    .map((h) => {
      const work = (h.get('edition') as Edition).get('work') as Work
      const loan = open.get(h.get('id') as string)
      return {
        id: h.get('id') as string,
        workId: work.get('id') as string,
        title: work.get('title') as string,
        sortTitle: (work.get('sortTitle') as string) ?? (work.get('title') as string),
        isbn: (h.get('edition') as Edition).get('isbn'),
        shelfId: h.get('shelfId'),
        room: h.get('room') as string | null,
        shelf: h.get('shelf') as string | null,
        callNumber: ((work.get('ddc') ?? work.get('lcc')) as string | null) ?? null,
        condition: h.get('condition'),
        ...copyFieldsOf(h),
        loan: loan ? loanJson(loan) : null
      }
    })
    .sort((a, b) => a.sortTitle.localeCompare(b.sortTitle))
}

/** A guest sees which copies there are, not what was paid for them or the owner's notes. */
const forViewer = <T extends object | null>(req: Request, copy: T): T =>
  copy && req.user!.get('role') === 'guest' ? { ...copy, boughtOn: null, price: null, currency: null, note: null } : copy

/** Physical books: scanning, rooms and shelves, loans and labels. */
export function physicalRouter(services: V2Services): Router {
  const r = express.Router()
  const read = [express.json({ limit: '1mb' }), requireUser]
  const write = [...read, memberOnly]
  const batch = [...read, adminOnly]

  // What the copies here cost, for members: guests don't see prices.
  r.get('/physical/spending', ...write, wrap(async (req, res) => {
    res.json({ totals: spending(await copiesWhere({ price: { [Op.gt]: 0 } }, await requestAccess(req), 100_000)) })
  }))

  r.post('/physical/csv/preview', ...batch, wrap(async (req, res) => {
    res.json({ rows: await previewPhysicalCsv(req.body?.csv) })
  }))

  r.post('/physical/csv', ...batch, wrap(async (req, res) => {
    res.json({ rows: await importPhysicalCsv(req.body?.csv, req.body?.selection) })
  }))

  r.get('/physical/csv', ...read, wrap(async (req, res) => {
    const copies = (await copiesWhere({}, await requestAccess(req))).map((copy) => forViewer(req, copy))
    const ids = [...new Set(copies.map((copy) => copy.workId))]
    const authors = new Map<string, string[]>()
    if (ids.length) {
      const credits = await WorkContributor.findAll({
        where: { workId: { [Op.in]: ids }, role: 'author' },
        include: [{ model: Contributor, as: 'contributor', attributes: ['name'] }],
        order: [['position', 'ASC'], ['id', 'ASC']]
      })
      for (const credit of credits) {
        const id = credit.get('workId') as string
        authors.set(id, [...(authors.get(id) ?? []), (credit.get('contributor') as Contributor).get('name') as string])
      }
    }
    res.attachment('physical-books.csv').type('text/csv').send(physicalCsv(copies.map((copy) => ({ ...copy, authors: (authors.get(copy.workId) ?? []).join('|') }))))
  }))

  r.post(
    '/physical/lookup',
    ...read,
    wrap(async (req, res) => {
      const code = String(req.body?.code ?? '')
      if (!code.trim()) throw new Error('Scan or type a code')
      const result = await lookupCode(services.plugins, code, providerOrder())
      if (result.code.kind === 'copy') return void res.json({ ...result, copy: forViewer(req, await copyDetails(result.code.value)) })
      res.json(result)
    })
  )
  // Every book in one photo of a shelf, read by the AI service. Nothing is added until the person says so.
  const reading = new Set<string>()
  r.post(
    '/physical/shelf-photo',
    requireUser,
    memberOnly,
    express.raw({ type: ['image/*', 'application/octet-stream'], limit: '10mb' }),
    wrap(async (req, res) => {
      const c = (services.ai ?? aiConfig)()
      if (!c) return void res.status(409).json({ error: 'No AI service is set up on this server' })
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('Send a photo of the shelf')
      const userId = req.user!.get('id') as string
      if (reading.has(userId)) return void res.status(429).json({ error: 'Wait for the answer to your last question' })
      reading.add(userId)
      const gone = new AbortController()
      res.on('close', () => gone.abort())
      try {
        res.json({ books: await booksInPhoto(req.body, await requestAccess(req), completer(c), gone.signal) })
      } catch (err) {
        if (!gone.signal.aborted) throw err
      } finally {
        reading.delete(userId)
      }
    })
  )
  // Checks a shelf: what was scanned there against what should be.
  r.post(
    '/physical/stocktake',
    ...read,
    wrap(async (req, res) => {
      const { shelfId, codes } = (req.body ?? {}) as { shelfId?: unknown; codes?: unknown }
      if (!Array.isArray(codes) || codes.length > 5000 || !codes.every((c) => typeof c === 'string')) throw new Error('codes must be a list of scanned codes')
      if (typeof shelfId !== 'string' || !UUID.test(shelfId) || !(await Shelf.findByPk(shelfId))) return void res.status(404).json({ error: 'Shelf not found' })
      const parsed = codes.map((c: string) => parseCode(c))
      const labels = parsed.filter((c) => c.kind === 'copy').map((c) => c.value)
      const isbns = parsed.flatMap((c) => (c.kind === 'isbn' ? [c.value, ...(c.isbn10 ? [c.isbn10] : [])] : []))
      const access = await requestAccess(req)
      const lists = [await copiesWhere({ shelfId }, access), await copiesWhere({ id: { [Op.in]: labels } }, access), await copiesWhere({ '$edition.isbn$': { [Op.in]: isbns } }, access)]
      const copies = [...new Map(lists.flat().map((copy) => [copy.id, forViewer(req, copy)])).values()]
      res.json(compareShelf(copies, shelfId, codes))
    })
  )
  r.post(
    '/physical/copies',
    ...write,
    wrap(async (req, res) => {
      const added = await addPhysicalCopy(Work.sequelize!, req.body ?? {})
      await boughtInPrint(added.workId)
      res.status(201).json(added)
    })
  )
  r.get(
    '/physical/copies',
    ...read,
    wrap(async (req, res) => {
      const where: Record<string, unknown> = {}
      if (typeof req.query.shelfId === 'string') where.shelfId = req.query.shelfId === 'none' ? null : req.query.shelfId
      if (typeof req.query.roomId === 'string') {
        const shelves = await Shelf.findAll({ where: { roomId: req.query.roomId }, attributes: ['id'] })
        where.shelfId = { [Op.in]: shelves.map((s) => s.get('id') as string) }
      }
      res.json({ copies: (await copiesWhere(where, await requestAccess(req))).map((copy) => forViewer(req, copy)) })
    })
  )
  r.get(
    '/physical/copies/:id',
    ...read,
    wrap(async (req, res) => {
      const copy = (await canSeeHolding(await requestAccess(req), String(req.params.id))) ? await copyDetails(String(req.params.id)) : null
      if (!copy) return void res.status(404).json({ error: 'Not found' })
      res.json(forViewer(req, copy))
    })
  )
  r.patch(
    '/physical/copies/:id',
    ...write,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      // Checked before anything changes, so a mistake in one field saves nothing.
      const fields = copyFields(req.body ?? {})
      if ('shelfId' in (req.body ?? {})) await shelveCopy(id, req.body.shelfId ?? null)
      if ('condition' in (req.body ?? {})) await Holding.update({ condition: req.body.condition || null }, { where: { id, kind: 'physical' } })
      if (Object.keys(fields).length) await Holding.update(fields as Record<string, unknown>, { where: { id, kind: 'physical' } })
      res.json(await copyDetails(id))
    })
  )
  r.delete(
    '/physical/copies/:id',
    ...write,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!(await canSeeHolding(await requestAccess(req), id))) return void res.status(404).end()
      // ?undo=true also takes away a book the same scan created.
      const n = req.query.undo === 'true' ? await undoPhysicalCopy(Work.sequelize!, id) : await Holding.destroy({ where: { id, kind: 'physical' } })
      res.status(n ? 204 : 404).end()
    })
  )
  // Where someone is in a print copy: typed, or read from a photo of the page.
  const seeCopy = async (req: express.Request) => {
    const id = String(req.params.id)
    if (!(await canSeeHolding(await requestAccess(req), id))) throw Object.assign(new Error('Not found'), { name: 'NotFound' })
    return id
  }
  r.get(
    '/physical/copies/:id/page',
    ...read,
    wrap(async (req, res) => {
      const id = await seeCopy(req)
      const [last] = await latestEvents(req.user!.get('id') as string, { holdingIds: [id], limit: 1 })
      const page = Number(/^page:(\d+)$/.exec((last?.get('locator') as string) ?? '')?.[1] ?? NaN)
      res.json({ page: Number.isFinite(page) ? page : null, pages: await copyPages(id), photo: !!tesseractPath() })
    })
  )
  r.post(
    '/physical/copies/:id/page',
    ...read,
    wrap(async (req, res) => {
      const id = await seeCopy(req)
      const { page, pages } = (req.body ?? {}) as { page?: unknown; pages?: unknown }
      res.json(await logPage(req.user!.get('id') as string, id, Number(page), pages === undefined || pages === null || pages === '' ? undefined : Number(pages)))
    })
  )
  r.post(
    '/physical/copies/:id/page-photo',
    requireUser,
    express.raw({ type: ['image/*', 'application/octet-stream'], limit: '15mb' }),
    wrap(async (req, res) => {
      const id = await seeCopy(req)
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('Send a photo of the page')
      res.json(await pageFromPhoto(req.body, await copyPages(id)))
    })
  )

  // Wishlist: books someone wants to buy in print.
  r.get(
    '/physical/wishlist',
    ...read,
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      let items = await printWishlist(req.user!.get('id') as string)
      if (!access.unrestricted) {
        const ok = new Set(await filterVisibleWorkIds(access, items.map((i) => i.workId)))
        items = items.filter((i) => ok.has(i.workId))
      }
      res.json({ items })
    })
  )
  r.put(
    '/physical/wishlist/:workId',
    ...read,
    wrap(async (req, res) => {
      const workId = String(req.params.workId)
      const visible = await filterVisibleWorkIds(await requestAccess(req), [workId])
      if (!visible.length || !(await Work.findByPk(workId, { attributes: ['id'] }))) throw Object.assign(new Error('Not found'), { name: 'NotFound' })
      res.json(await setWantPrint(req.user!.get('id') as string, workId, req.body?.want !== false))
    })
  )

  r.get(
    '/physical/copies/:id/label.svg',
    ...read,
    wrap(async (req, res) => {
      res.type('image/svg+xml').send(await labelSvg(publicUrl(req), String(req.params.id)))
    })
  )
  r.post(
    '/physical/labels',
    ...read,
    wrap(async (req, res) => {
      const ids = (req.body?.copyIds as string[] | undefined) ?? []
      const where: Record<string, unknown> = {}
      if (ids.length) where.id = { [Op.in]: ids }
      else if (req.body?.shelfId) where.shelfId = req.body.shelfId
      else throw new Error('Choose copies or a shelf')
      const copies = await copiesWhere(where, await requestAccess(req))
      res.type('text/html').send(await labelSheet(publicUrl(req), copies, 'Shelf labels'))
    })
  )

  // Rooms and shelves
  r.get(
    '/physical/rooms',
    ...read,
    wrap(async (_req, res) => {
      const rooms = await Room.findAll({ include: [{ model: Shelf, as: 'shelves' }], order: [['position', 'ASC'], ['name', 'ASC']] })
      const counts = await Holding.count({ where: { kind: 'physical' }, group: ['shelfId'] })
      res.json({
        rooms: rooms.map(roomJson),
        counts: Object.fromEntries((counts as unknown as { shelfId: string | null; count: number }[]).map((c) => [c.shelfId ?? 'none', Number(c.count)]))
      })
    })
  )
  r.post(
    '/physical/rooms',
    ...write,
    wrap(async (req, res) => {
      const name = String(req.body?.name ?? '').trim()
      if (!name) throw new Error('A room needs a name')
      const room = await Room.create({ name, note: req.body?.note, position: Number(req.body?.position ?? 0) })
      res.status(201).json(roomJson(room))
    })
  )
  r.patch(
    '/physical/rooms/:id',
    ...write,
    wrap(async (req, res) => {
      const room = await Room.findByPk(String(req.params.id), { include: [{ model: Shelf, as: 'shelves' }] })
      if (!room) return void res.status(404).json({ error: 'Not found' })
      for (const k of ['name', 'note', 'position'] as const) if (k in (req.body ?? {})) room.set(k, req.body[k])
      await room.save()
      for (const s of (room.get('shelves') as Shelf[]) ?? []) await refreshShelfNames(s.get('id') as string)
      res.json(roomJson(room))
    })
  )
  r.delete(
    '/physical/rooms/:id',
    ...write,
    wrap(async (req, res) => {
      await deleteRoom(String(req.params.id))
      res.status(204).end()
    })
  )
  r.post(
    '/physical/rooms/:id/shelves',
    ...write,
    wrap(async (req, res) => {
      if (!(await Room.findByPk(String(req.params.id)))) return void res.status(404).json({ error: 'Room not found' })
      const name = String(req.body?.name ?? '').trim()
      if (!name) throw new Error('A shelf needs a name')
      const shelf = await Shelf.create({ roomId: String(req.params.id), name, note: req.body?.note, position: Number(req.body?.position ?? 0) })
      res.status(201).json({ id: shelf.get('id'), name, roomId: shelf.get('roomId') })
    })
  )
  r.patch(
    '/physical/shelves/:id',
    ...write,
    wrap(async (req, res) => {
      const shelf = await Shelf.findByPk(String(req.params.id))
      if (!shelf) return void res.status(404).json({ error: 'Not found' })
      for (const k of ['name', 'note', 'position', 'roomId'] as const) if (k in (req.body ?? {})) shelf.set(k, req.body[k])
      await shelf.save()
      await refreshShelfNames(shelf.get('id') as string)
      res.json({ id: shelf.get('id'), name: shelf.get('name'), roomId: shelf.get('roomId') })
    })
  )
  r.delete(
    '/physical/shelves/:id',
    ...write,
    wrap(async (req, res) => {
      await deleteShelf(String(req.params.id))
      res.status(204).end()
    })
  )

  // Loans
  r.get(
    '/physical/loans',
    ...read,
    wrap(async (req, res) => {
      const where: Record<string, unknown> = {}
      if (req.query.status === 'open') where.returnedAt = null
      if (req.query.status === 'overdue') Object.assign(where, { returnedAt: null, dueAt: { [Op.lt]: new Date() } })
      const loans = await Loan.findAll({
        where,
        include: [{ model: Holding, as: 'holding', include: [{ model: Edition, as: 'edition', include: [{ model: Work, as: 'work', attributes: ['id', 'title'] }] }] }],
        order: [['outAt', 'DESC']],
        limit: 1000
      })
      res.json({
        loans: loans.map((l) => {
          const work = ((l.get('holding') as Holding).get('edition') as Edition).get('work') as Work
          return { ...loanJson(l), workId: work.get('id'), title: work.get('title') }
        })
      })
    })
  )
  r.post(
    '/physical/copies/:id/lend',
    ...write,
    wrap(async (req, res) => {
      const { borrower, dueAt, note, contact } = (req.body ?? {}) as { borrower?: string; dueAt?: string; note?: string; contact?: string }
      if (!borrower?.trim()) throw new Error('Who is borrowing it?')
      const due = dueAt ? new Date(dueAt) : undefined
      if (due && Number.isNaN(due.getTime())) throw new Error('That due date is not a date')
      res.status(201).json(loanJson(await lend(String(req.params.id), borrower.trim(), due, note, contact)))
    })
  )
  r.post(
    '/physical/loans/:id/return',
    ...write,
    wrap(async (req, res) => {
      res.json(loanJson(await returnLoan(String(req.params.id))))
    })
  )
  r.patch(
    '/physical/loans/:id',
    ...write,
    wrap(async (req, res) => {
      const loan = await Loan.findByPk(String(req.params.id))
      if (!loan) return void res.status(404).json({ error: 'Not found' })
      if ('dueAt' in (req.body ?? {})) loan.set({ dueAt: req.body.dueAt ? new Date(req.body.dueAt) : null, remindedAt: null })
      for (const k of ['borrower', 'note', 'contact'] as const) if (k in (req.body ?? {})) loan.set(k, req.body[k])
      await loan.save()
      res.json(loanJson(loan))
    })
  )

  return r
}
