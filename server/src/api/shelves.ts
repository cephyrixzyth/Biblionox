import express, { type Request, type Router } from 'express'
import { Op } from 'sequelize'
import { canSeeWork, holdingAllowed, requestAccess, visibleWorks, type Access } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { cleanRules, workOrder, workWhere, type WorkRules } from '../library/work-filters.js'
import { Edition, File, Holding, SHELF_KINDS, ReadingShelf, ReadingShelfItem, Work, type ShelfKind } from '../model/index.js'
import { loadForList, worksJson } from './library.js'
import { wrap } from './util.js'
import { UUID } from '../ids.js'



/** Books of a shelf that can be put in order. */
const ORDERED = 1000

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

function cleanName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : ''
  if (!n) throw bad('Give the shelf a name')
  return n.slice(0, 120)
}

function rulesOf(input: unknown): WorkRules {
  try {
    return cleanRules(input)
  } catch (err) {
    throw bad((err as Error).message)
  }
}

/** The shelf another is to stand in: one of the person's own, and not the shelf itself or one inside it. */
async function parentOf(input: unknown, userId: string, shelfId?: string): Promise<string | null> {
  if (input === undefined || input === null || input === '') return null
  const parents = new Map((await ReadingShelf.findAll({ attributes: ['id', 'parentId'], where: { userId } })).map((s) => [s.get('id') as string, s.get('parentId') as string | null]))
  if (typeof input !== 'string' || !parents.has(input)) throw bad('Shelf not found')
  const seen = new Set<string>()
  for (let at: string | null | undefined = input; at && !seen.has(at); at = parents.get(at)) {
    if (at === shelfId) throw bad('A shelf cannot stand inside itself')
    seen.add(at)
  }
  return input
}

/** A manual shelf's books, in the order they were given, or else newest first; a smart shelf's books, by its rules. */
export function shelfQuery(shelf: ReadingShelf, userId: string, access: Access) {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  if (shelf.get('kind') === 'smart') {
    const rules = (shelf.get('rules') ?? {}) as WorkRules
    return { where: workWhere(rules, userId, access), order: workOrder(rules.sort, userId) }
  }
  const id = sequelize.escape(shelf.get('id') as string)
  const item = (field: string) => `(SELECT MAX(s.${c(field)}) FROM ${c('reading_shelf_items')} s WHERE s.${c('shelfId')} = ${id} AND s.${c('workId')} = ${c('Work')}.${c('id')})`
  return {
    where: {
      [Op.and]: [sequelize.literal(`${c('Work')}.${c('id')} IN (SELECT s.${c('workId')} FROM ${c('reading_shelf_items')} s WHERE s.${c('shelfId')} = ${id})`), visibleWorks(access)]
    },
    // As arranged; those put on since come after, the most recently shelved first.
    order: [
      [sequelize.literal(`CASE WHEN ${item('position')} IS NULL THEN 1 ELSE 0 END`), 'ASC'],
      [sequelize.literal(item('position')), 'ASC'],
      [sequelize.literal(item('createdAt')), 'DESC'],
      ['id', 'ASC']
    ] as never
  }
}

const shelfJson = (s: ReadingShelf, books: number, contains?: boolean) => ({
  id: s.get('id'),
  name: s.get('name'),
  kind: s.get('kind'),
  parentId: s.get('parentId') ?? null,
  rules: s.get('kind') === 'smart' ? (s.get('rules') ?? {}) : null,
  books,
  ...(contains === undefined ? {} : { contains })
})

/** Each person's shelves: /api/v2/shelves. */
export function shelvesRouter(): Router {
  const r = express.Router()
  r.use('/shelves', requireUser)

  const own = async (req: Request) => {
    const id = String(req.params.id)
    if (!UUID.test(id)) return null
    return ReadingShelf.findOne({ where: { id, userId: req.user!.get('id') } })
  }

  r.get(
    '/shelves',
    wrap(async (req, res) => {
      const userId = req.user!.get('id') as string
      const shelves = await ReadingShelf.findAll({ where: { userId }, order: [['name', 'ASC'], ['id', 'ASC']] })
      const workId = typeof req.query.workId === 'string' && UUID.test(req.query.workId) ? req.query.workId : null
      const manualIds = shelves.filter((s) => s.get('kind') === 'manual').map((s) => s.get('id') as string)
      const counts = new Map<string, number>()
      const holding = new Set<string>()
      if (manualIds.length) {
        const rows = (await ReadingShelfItem.findAll({
          attributes: ['shelfId', [Work.sequelize!.fn('COUNT', Work.sequelize!.col('id')), 'n']],
          where: { shelfId: { [Op.in]: manualIds } },
          group: ['shelfId'],
          raw: true
        })) as unknown as { shelfId: string; n: number | string }[]
        for (const row of rows) counts.set(row.shelfId, Number(row.n))
        if (workId) for (const item of await ReadingShelfItem.findAll({ where: { shelfId: { [Op.in]: manualIds }, workId } })) holding.add(item.get('shelfId') as string)
      }
      const out = []
      const access = await requestAccess(req)
      for (const s of shelves) {
        const id = s.get('id') as string
        const query = shelfQuery(s, userId, access)
        const books = s.get('kind') === 'smart' ? await Work.count({ where: query.where }) : (counts.get(id) ?? 0)
        // The first few books, for the covers on the shelves page; not needed when listing for one book.
        const covers = workId || !books ? [] : (await Work.findAll({ attributes: ['id'], where: query.where, order: query.order, limit: 3 })).map((w) => w.get('id') as string)
        out.push({ ...shelfJson(s, books, workId && s.get('kind') === 'manual' ? holding.has(id) : undefined), ...(workId ? {} : { covers }) })
      }
      res.json({ shelves: out })
    })
  )

  r.post(
    '/shelves',
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { name?: unknown; kind?: unknown; rules?: unknown; workIds?: unknown; parentId?: unknown }
      const kind = (body.kind ?? 'manual') as ShelfKind
      if (!(SHELF_KINDS as readonly string[]).includes(kind)) throw bad(`kind must be one of ${SHELF_KINDS.join(', ')}`)
      const shelf = await ReadingShelf.create({
        userId: req.user!.get('id'),
        name: cleanName(body.name),
        kind,
        parentId: await parentOf(body.parentId, req.user!.get('id') as string),
        rules: kind === 'smart' ? rulesOf(body.rules) : null
      })
      // A manual shelf can start with books on it, such as the book it was made from.
      const workIds = kind === 'manual' && Array.isArray(body.workIds) ? body.workIds.filter((w): w is string => typeof w === 'string' && UUID.test(w)).slice(0, 200) : []
      const known = workIds.length ? await Work.findAll({ attributes: ['id'], where: { [Op.and]: [{ id: { [Op.in]: workIds } }, visibleWorks(await requestAccess(req))] } }) : []
      for (const w of known) await ReadingShelfItem.create({ shelfId: shelf.get('id'), workId: w.get('id') })
      res.status(201).json(shelfJson(shelf, known.length))
    })
  )

  r.get(
    '/shelves/:id',
    wrap(async (req, res) => {
      const shelf = await own(req)
      if (!shelf) return void res.status(404).json({ error: 'Shelf not found' })
      const userId = req.user!.get('id') as string
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 60) || 60))
      const offset = Math.max(0, Number(req.query.offset ?? 0) || 0)
      const access = await requestAccess(req)
      const { where, order } = shelfQuery(shelf, userId, access)
      const total = await Work.count({ where })
      const page = await Work.findAll({ attributes: ['id'], where, order, offset, limit })
      const works = await worksJson(await loadForList(page.map((w) => w.get('id') as string)), userId, access)
      res.json({ ...shelfJson(shelf, total), total, works })
    })
  )

  r.patch(
    '/shelves/:id',
    wrap(async (req, res) => {
      const shelf = await own(req)
      if (!shelf) return void res.status(404).json({ error: 'Shelf not found' })
      const body = (req.body ?? {}) as { name?: unknown; rules?: unknown; parentId?: unknown }
      if (body.name !== undefined) shelf.set('name', cleanName(body.name))
      if (body.rules !== undefined) {
        if (shelf.get('kind') !== 'smart') throw bad('Only smart shelves have rules')
        shelf.set('rules', rulesOf(body.rules))
      }
      if (body.parentId !== undefined) shelf.set('parentId', await parentOf(body.parentId, req.user!.get('id') as string, shelf.get('id') as string))
      await shelf.save()
      const books = await Work.count({ where: shelfQuery(shelf, req.user!.get('id') as string, await requestAccess(req)).where })
      res.json(shelfJson(shelf, books))
    })
  )

  r.delete(
    '/shelves/:id',
    wrap(async (req, res) => {
      const shelf = await own(req)
      if (!shelf) return void res.status(404).json({ error: 'Shelf not found' })
      await ReadingShelfItem.destroy({ where: { shelfId: shelf.get('id') } })
      await ReadingShelf.update({ parentId: shelf.get('parentId') ?? null }, { where: { parentId: shelf.get('id'), userId: shelf.get('userId') } })
      await shelf.destroy()
      res.status(204).end()
    })
  )

  // The order of a manual shelf. Books left out of the list come after those in it; an empty list goes back to newest first.
  r.put(
    '/shelves/:id/order',
    wrap(async (req, res) => {
      const shelf = await own(req)
      if (!shelf) return void res.status(404).json({ error: 'Shelf not found' })
      if (shelf.get('kind') !== 'manual') throw bad('A smart shelf is ordered by its rules')
      const given = (req.body as { workIds?: unknown } | undefined)?.workIds
      if (!Array.isArray(given) || given.length > ORDERED || !given.every((w) => typeof w === 'string' && UUID.test(w))) throw bad('Give the books in order')
      const shelfId = shelf.get('id') as string
      const place = new Map([...new Set(given as string[])].map((w, i) => [w, i]))
      await Work.sequelize!.transaction(async (transaction) => {
        for (const item of await ReadingShelfItem.findAll({ where: { shelfId }, transaction })) {
          const position = place.get(item.get('workId') as string) ?? null
          if (item.get('position') !== position) await item.update({ position }, { transaction })
        }
      })
      res.status(204).end()
    })
  )

  // The PDFs on a shelf in its order, to play sheet music through one piece after another.
  r.get(
    '/shelves/:id/setlist',
    wrap(async (req, res) => {
      const shelf = await own(req)
      if (!shelf) return void res.status(404).json({ error: 'Shelf not found' })
      const access = await requestAccess(req)
      const { where, order } = shelfQuery(shelf, req.user!.get('id') as string, access)
      const ids = (await Work.findAll({ attributes: ['id'], where, order, limit: ORDERED })).map((w) => w.get('id') as string)
      const rows = await Work.findAll({
        attributes: ['id', 'title'],
        where: { id: { [Op.in]: ids } },
        include: [{ model: Edition, as: 'editions', attributes: ['id'], include: [{ model: Holding, as: 'holdings', attributes: ['id', 'libraryId'], include: [{ model: File, as: 'files', attributes: ['id', 'path'] }] }] }]
      })
      const pieces = new Map<string, { workId: string; holdingId: string; title: string }>()
      for (const w of rows) {
        const copies = ((w.get('editions') as Edition[]) ?? []).flatMap((e) => (e.get('holdings') as Holding[]) ?? []).filter((h) => holdingAllowed(access, h.get('libraryId') as string | null))
        // A copy with other files beside its PDF would open one of those.
        const copy = copies.find((h) => ((h.get('files') as File[]) ?? []).length > 0 && (h.get('files') as File[]).every((f) => /\.pdf$/i.test(f.get('path') as string)))
        if (copy) pieces.set(w.get('id') as string, { workId: w.get('id') as string, holdingId: copy.get('id') as string, title: w.get('title') as string })
      }
      res.json({ name: shelf.get('name'), pieces: ids.map((id) => pieces.get(id)).filter(Boolean) })
    })
  )

  r.put(
    '/shelves/:id/works/:workId',
    wrap(async (req, res) => {
      const shelf = await own(req)
      if (!shelf) return void res.status(404).json({ error: 'Shelf not found' })
      if (shelf.get('kind') !== 'manual') throw bad('Books join a smart shelf by matching its rules')
      const workId = String(req.params.workId)
      if (!UUID.test(workId) || !(await canSeeWork(await requestAccess(req), workId))) return void res.status(404).json({ error: 'Book not found' })
      const [, created] = await ReadingShelfItem.findOrCreate({ where: { shelfId: shelf.get('id'), workId }, defaults: { shelfId: shelf.get('id'), workId } })
      res.status(created ? 201 : 200).json({ ok: true })
    })
  )

  r.delete(
    '/shelves/:id/works/:workId',
    wrap(async (req, res) => {
      const shelf = await own(req)
      if (!shelf) return void res.status(404).json({ error: 'Shelf not found' })
      await ReadingShelfItem.destroy({ where: { shelfId: shelf.get('id'), workId: String(req.params.workId) } })
      res.status(204).end()
    })
  )

  return r
}
