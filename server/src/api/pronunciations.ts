import express, { type Request, type Router } from 'express'
import { Op } from 'sequelize'
import { canSeeWork, filterVisibleWorkIds, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import { bad } from '../library/listening.js'
import { pronunciationsFor } from '../library/pronunciations.js'
import { Pronunciation, Series, Work, WorkSeries } from '../model/index.js'
import { notGuest, wrap } from './util.js'

const PER_PERSON = 500

const me = (req: Request) => req.user!.get('id') as string
const words = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const id = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : null)

/** A series is only there for someone who may see one of its books. */
async function canSeeSeries(req: Request, seriesId: string) {
  const links = await WorkSeries.findAll({ attributes: ['workId'], where: { seriesId } })
  return (await filterVisibleWorkIds(await requestAccess(req), links.map((l) => l.get('workId') as string))).length > 0
}

/** How words are said by synthetic voices, each person's own: /api/v2/pronunciations. */
export function pronunciationsRouter(): Router {
  const r = express.Router()
  r.use('/pronunciations', express.json({ limit: '8kb' }), requireUser)

  // With ?workId=, the rules that bear on that book; without, all of this person's.
  r.get(
    '/pronunciations',
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      const workId = id(req.query.workId)
      if (req.query.workId !== undefined && (!workId || !(await canSeeWork(access, workId)))) return void res.status(404).json({ error: 'Book not found' })
      const links = workId ? await WorkSeries.findAll({ where: { workId }, include: [{ model: Series, as: 'series', attributes: ['name', 'kind'], where: { kind: 'series' } }] }) : []
      const series = links.map((l) => ({ id: l.get('seriesId') as string, name: (l.get('series') as Series).get('name') as string }))
      const where = workId
        ? { userId: me(req), [Op.or]: [{ workId: null, seriesId: null }, { workId }, { seriesId: { [Op.in]: series.map((s) => s.id) } }] }
        : { userId: me(req) }
      const rows = await Pronunciation.findAll({ where, order: [['term', 'ASC'], ['createdAt', 'ASC']] })
      // Names of books and series only for those this person may still see.
      const works = [...new Set(rows.map((p) => p.get('workId') as string | null).filter((w): w is string => !!w))]
      const seen = new Set(await filterVisibleWorkIds(access, works))
      const titles = new Map((await Work.findAll({ attributes: ['id', 'title'], where: { id: { [Op.in]: [...seen] } } })).map((w) => [w.get('id') as string, w.get('title') as string]))
      const names = new Map<string, string>()
      for (const sid of new Set(rows.map((p) => p.get('seriesId') as string | null).filter((s): s is string => !!s))) {
        const row = (await canSeeSeries(req, sid)) ? await Series.findByPk(sid) : null
        if (row) names.set(sid, row.get('name') as string)
      }
      const entries = rows
        .filter((p) => (p.get('workId') ? titles.has(p.get('workId') as string) : p.get('seriesId') ? names.has(p.get('seriesId') as string) : true))
        .map((p) => ({
          id: p.get('id'),
          term: p.get('term'),
          say: p.get('say'),
          workId: p.get('workId') ?? null,
          seriesId: p.get('seriesId') ?? null,
          about: p.get('workId') ? titles.get(p.get('workId') as string) : p.get('seriesId') ? names.get(p.get('seriesId') as string) : null
        }))
      res.json({ entries, series, apply: await pronunciationsFor(me(req), workId) })
    })
  )

  // Saying a word again in the same place replaces what was there.
  r.post(
    '/pronunciations',
    notGuest,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { term?: unknown; say?: unknown; workId?: unknown; seriesId?: unknown }
      const term = words(b.term, 100)
      const say = words(b.say, 200)
      if (!term || !say) throw bad('Give the word and how to say it')
      if (b.workId && b.seriesId) throw bad('Choose a book or a series, not both')
      const workId = b.workId ? id(b.workId) : null
      const seriesId = b.seriesId ? id(b.seriesId) : null
      if (b.workId && (!workId || !(await canSeeWork(await requestAccess(req), workId)))) return void res.status(404).json({ error: 'Book not found' })
      if (b.seriesId && (!seriesId || !(await canSeeSeries(req, seriesId)))) return void res.status(404).json({ error: 'Series not found' })
      const userId = me(req)
      const here = await Pronunciation.findAll({ where: { userId, workId, seriesId } })
      const same = here.find((p) => (p.get('term') as string).toLowerCase() === term.toLowerCase())
      if (!same && (await Pronunciation.count({ where: { userId } })) >= PER_PERSON) throw bad(`Up to ${PER_PERSON} pronunciations each`)
      if (same) await same.update({ term, say })
      else await Pronunciation.create({ userId, workId, seriesId, term, say })
      res.status(same ? 200 : 201).json({ ok: true })
    })
  )

  r.delete(
    '/pronunciations/:id',
    notGuest,
    wrap(async (req, res) => {
      const row = id(req.params.id)
      if (row) await Pronunciation.destroy({ where: { id: row, userId: me(req) } })
      res.status(204).end()
    })
  )

  return r
}
