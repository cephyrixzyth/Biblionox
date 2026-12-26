import express, { type Request, type Response, type Router } from 'express'
import { Op } from 'sequelize'
import { canSeeWork, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { removeCopies } from '../housekeeping/duplicates.js'
import { UUID } from '../ids.js'
import { WRITE_FILES_JOB, writesFiles } from '../jobs/metadata.js'
import { cleanStatePatch, setState } from '../journal/service.js'
import { editBook, effectiveBook, rememberFileValues } from '../library/book-metadata.js'
import { setOverride } from '../library/metadata.js'
import { providerOrder } from '../library/providers.js'
import { addWorkTags, cleanTags } from '../library/tags.js'
import { cleanRules, workOrder, workWhere, type WorkRules } from '../library/work-filters.js'
import { Edition, HealthIgnore, Holding, MetadataValue, ReadingShelf, ReadingShelfItem, Work, WorkSeries, WorkTag } from '../model/index.js'
import type { V2Services } from './v2.js'
import { wrap } from './util.js'

/** Books one request may act on; the web app sends a larger selection in several. */
export const SELECTION_MAX = 500
/** Books "select all" picks up at most. */
export const SELECT_ALL_MAX = 5000

const MINE = ['status', 'shelf-add', 'shelf-remove'] as const
const SHARED = ['tags-add', 'tags-remove', 'genres-add', 'genres-remove', 'series', 'remove'] as const

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

export interface SelectionResult {
  workId: string
  ok: boolean
  title?: string
  /** 'not-found', or why it could not be done. */
  error?: string
}

function chosen(body: Record<string, unknown>): string[] {
  const ids = Array.isArray(body.workIds) ? [...new Set(body.workIds.filter((x): x is string => typeof x === 'string' && UUID.test(x)))] : []
  if (!ids.length) throw bad('No books chosen')
  if (ids.length > SELECTION_MAX) throw bad(`At most ${SELECTION_MAX} books at once`)
  return ids
}

/** Runs one step per book, in the order given. A book that fails does not stop the others. */
async function eachBook(req: Request, ids: string[], step: (work: Work, index: number) => Promise<void>): Promise<SelectionResult[]> {
  const access = await requestAccess(req)
  const results: SelectionResult[] = []
  for (const [index, workId] of ids.entries()) {
    const work = (await canSeeWork(access, workId)) ? await Work.findByPk(workId) : null
    if (!work) {
      results.push({ workId, ok: false, error: 'not-found' })
      continue
    }
    const title = work.get('title') as string
    try {
      await step(work, index)
      results.push({ workId, title, ok: true })
    } catch (err) {
      // Database and file errors stay in the log: they name tables and folders.
      const named = err instanceof Error && (err.name === 'BadInput' || err.name === 'Error')
      if (!named) console.error('selection', err)
      results.push({ workId, title, ok: false, error: named ? (err as Error).message : 'Something went wrong on the server' })
    }
  }
  return results
}

/**
 * Takes a book out of the library without touching its files: scans are told to skip them, the
 * same way as for a removed duplicate, so it doesn't come back.
 */
export async function forgetWork(workId: string) {
  const holdings = await Holding.findAll({ attributes: ['id'], include: [{ model: Edition, as: 'edition', attributes: [], where: { workId } }] })
  const gone = await removeCopies(Work.sequelize!, holdings.map((h) => h.get('id') as string), { reason: 'removed', excludeMissing: true })
  if (gone.problems.length) throw new Error(gone.problems.join('; '))
  await MetadataValue.destroy({ where: { entityType: 'work', entityId: workId } })
  await HealthIgnore.destroy({ where: { issue: `missing-metadata:${workId}` } })
  await Work.destroy({ where: { id: workId } })
}

/** Many books at once: the ones picked on the Library page. */
export function selectionRouter(services: V2Services): Router {
  const r = express.Router()
  const json = [express.json({ limit: '256kb' }), requireUser]
  const me = (req: Request) => req.user!.get('id') as string

  // Every book the filters match, in the order shown, for "select all".
  r.get(
    '/work-ids',
    requireUser,
    wrap(async (req, res) => {
      let rules: WorkRules
      try {
        rules = cleanRules(req.query)
      } catch (err) {
        throw bad((err as Error).message)
      }
      const where = workWhere(rules, me(req), await requestAccess(req))
      const total = await Work.count({ where })
      const rows = await Work.findAll({ attributes: ['id'], where, order: workOrder(rules.sort, me(req)), limit: SELECT_ALL_MAX })
      res.json({ total, ids: rows.map((w) => w.get('id') as string) })
    })
  )

  // Changes to the person's own things: reading status and their shelves.
  r.post(
    '/selection/mine',
    ...json,
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>
      const action = body.action as (typeof MINE)[number]
      if (!MINE.includes(action)) throw bad(`action must be one of ${MINE.join(', ')}`)
      const ids = chosen(body)
      if (action === 'status') {
        const patch = cleanStatePatch({ status: body.status ?? null })
        return void res.json({ results: await eachBook(req, ids, async (w) => void (await setState(me(req), w.get('id') as string, patch))) })
      }
      const shelfId = String(body.shelfId ?? '')
      const shelf = UUID.test(shelfId) ? await ReadingShelf.findOne({ where: { id: shelfId, userId: me(req) } }) : null
      if (!shelf) return void res.status(404).json({ error: 'Shelf not found' })
      if (shelf.get('kind') !== 'manual') throw bad('Books join a smart shelf by matching its rules')
      const results = await eachBook(req, ids, async (w) => {
        const where = { shelfId, workId: w.get('id') as string }
        if (action === 'shelf-add') await ReadingShelfItem.findOrCreate({ where, defaults: where })
        else await ReadingShelfItem.destroy({ where })
      })
      res.json({ results })
    })
  )

  // Changes to the library everyone shares, for admins.
  r.post(
    '/selection/books',
    ...json,
    wrap(async (req: Request, res: Response) => {
      if (req.user!.get('role') !== 'admin') return void res.status(403).json({ error: 'Admins only' })
      if (req.user!.get('kidsMode')) return void res.status(403).json({ error: 'Turn off kids mode first' })
      const body = (req.body ?? {}) as Record<string, unknown>
      const action = body.action as (typeof SHARED)[number]
      if (!SHARED.includes(action)) throw bad(`action must be one of ${SHARED.join(', ')}`)
      const ids = chosen(body)
      const writeFiles = async (workId: string) => {
        if (services.queue && (await writesFiles(workId))) await services.queue.enqueue(WRITE_FILES_JOB, { workId })
      }
      let step: (work: Work, index: number) => Promise<void>

      if (action === 'remove') {
        step = async (w) => forgetWork(w.get('id') as string)
      } else if (action === 'series') {
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 500) : ''
        if (!name) throw bad('Give the series a name')
        const start = body.start === undefined ? 1 : Number(body.start)
        if (!Number.isInteger(start) || start < 0 || start > 100_000) throw bad('Numbering starts at a whole number from 0 to 100000')
        step = async (w, index) => {
          const workId = w.get('id') as string
          await rememberFileValues(workId)
          // The series given replaces the ones the book was in; the number follows the order chosen.
          await WorkSeries.destroy({ where: { workId } })
          await editBook(workId, { series: { name, position: String(start + index) } }, providerOrder())
          await writeFiles(workId)
        }
      } else {
        const names = Array.isArray(body.names) ? body.names.map((x) => String(x).trim()).filter(Boolean).slice(0, 50) : []
        if (!names.length) throw bad('Type at least one name')
        const keys = new Set(cleanTags(names))
        if (action === 'tags-add') step = async (w) => addWorkTags(w.get('id') as string, names)
        else if (action === 'tags-remove') step = async (w) => void (await WorkTag.destroy({ where: { workId: w.get('id') as string, tag: { [Op.in]: [...keys] } } }))
        else
          step = async (w) => {
            const workId = w.get('id') as string
            await rememberFileValues(workId)
            const have = (await effectiveBook(workId, providerOrder())).genres
            const same = (g: string) => keys.has(cleanTags([g])[0] ?? '')
            let next: string[]
            if (action === 'genres-add') {
              const has = new Set(cleanTags(have))
              next = [...have, ...names.filter((n) => !has.has(cleanTags([n])[0]))]
            } else next = have.filter((g) => !same(g))
            if (next.length === have.length) return
            // Stored as the person's own value even when empty, so taking the last genre off holds.
            await setOverride('work', workId, 'genres', next)
            await writeFiles(workId)
          }
      }
      const results = await eachBook(req, ids, step)
      const done = results.filter((x) => x.ok).length
      res.locals.activity = action === 'remove' ? `Removed ${done} book${done === 1 ? '' : 's'} from the library (files kept)` : `Changed ${done} book${done === 1 ? '' : 's'} at once (${action})`
      res.json({ results })
    })
  )

  return r
}
