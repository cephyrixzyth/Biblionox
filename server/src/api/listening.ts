import express, { type Request, type Router } from 'express'
import { Op } from 'sequelize'
import { canSeeHolding, canSeeWork, filterVisibleWorkIds, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { advanceQueue, audioHoldingOf, bad, enqueue, queueOf, renumber, replaceQueue, saveSettings, settingsFor, worksExist } from '../library/listening.js'
import { nextInSeries } from '../library/next-in-series.js'
import { Playlist, PlaylistItem, PlayQueueItem } from '../model/index.js'
import { loadForList, worksJson } from './library.js'
import { wrap } from './util.js'
import { UUID } from '../ids.js'



const uuidList = (v: unknown, max = 500): string[] => {
  if (!Array.isArray(v)) throw bad('Give a list of ids')
  return v.filter((w): w is string => typeof w === 'string' && UUID.test(w)).slice(0, max)
}

function cleanName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : ''
  if (!n) throw bad('Give the playlist a name')
  return n.slice(0, 120)
}

const me = (req: Request) => req.user!.get('id') as string

/** Up Next, playlists and player settings: /api/v2/queue, /api/v2/playlists, /api/v2/listening. */
export function listeningRouter(): Router {
  const r = express.Router()
  for (const p of ['/queue', '/playlists', '/listening']) r.use(p, express.json({ limit: '256kb' }), requireUser)

  // ---- Up Next ----

  // What a person may play: books they can see, in libraries they can use.
  const playable = async (req: Request) => {
    const access = await requestAccess(req)
    return (holdingId: string) => canSeeHolding(access, holdingId)
  }

  async function queueJson(req: Request) {
    const userId = me(req)
    const access = await requestAccess(req)
    const items = await queueOf(userId)
    const visible = await filterVisibleWorkIds(access, items.map((i) => i.get('workId') as string))
    const works = await worksJson(await loadForList(visible), userId, access)
    const byId = new Map(works.map((w) => [w.id as string, w]))
    return {
      items: items
        .filter((i) => byId.has(i.get('workId') as string))
        .map((i) => ({ id: i.get('id'), workId: i.get('workId'), holdingId: i.get('holdingId'), work: byId.get(i.get('workId') as string) }))
    }
  }

  r.get(
    '/queue',
    wrap(async (req, res) => res.json(await queueJson(req)))
  )

  // Add one book: { workId, holdingId?, next? }.
  r.post(
    '/queue',
    wrap(async (req, res) => {
      const { workId, holdingId, next } = (req.body ?? {}) as { workId?: unknown; holdingId?: unknown; next?: unknown }
      if (typeof workId !== 'string' || !UUID.test(workId)) throw bad('workId is needed')
      if (!(await canSeeWork(await requestAccess(req), workId))) return void res.status(404).json({ error: 'Book not found' })
      const copy = await audioHoldingOf(workId, typeof holdingId === 'string' ? holdingId : null)
      if (!copy || !(await (await playable(req))(copy))) throw bad('That book has no audiobook to play')
      await enqueue(me(req), workId, copy, next === true)
      res.status(201).json(await queueJson(req))
    })
  )

  // Reorder ({ ids: item ids in the new order }) or replace ({ workIds }).
  r.put(
    '/queue',
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { ids?: unknown; workIds?: unknown }
      const userId = me(req)
      if (body.workIds !== undefined) await replaceQueue(userId, await filterVisibleWorkIds(await requestAccess(req), uuidList(body.workIds)))
      else {
        const order = uuidList(body.ids)
        const items = await queueOf(userId)
        const rank = new Map(order.map((id, i) => [id, i]))
        // Items not named keep their place after the named ones.
        const sorted = items.slice().sort((a, b) => (rank.get(a.get('id') as string) ?? order.length) - (rank.get(b.get('id') as string) ?? order.length))
        await renumber(sorted)
      }
      res.json(await queueJson(req))
    })
  )

  r.delete(
    '/queue',
    wrap(async (req, res) => {
      await PlayQueueItem.destroy({ where: { userId: me(req) } })
      res.status(204).end()
    })
  )

  r.delete(
    '/queue/:id',
    wrap(async (req, res) => {
      const id = String(req.params.id)
      if (!UUID.test(id)) return void res.status(404).json({ error: 'Not in Up Next' })
      // An item id, or a work id, so a book page can take its book off without knowing the item.
      await PlayQueueItem.destroy({ where: { userId: me(req), [Op.or]: [{ id }, { workId: id }] } })
      await renumber(await queueOf(me(req)))
      res.status(204).end()
    })
  )

  // The player finished a book (or skipped ahead): take the next one off Up Next.
  r.post(
    '/queue/advance',
    wrap(async (req, res) => {
      const { finishedWorkId } = (req.body ?? {}) as { finishedWorkId?: unknown }
      const next = await advanceQueue(me(req), typeof finishedWorkId === 'string' && UUID.test(finishedWorkId) ? finishedWorkId : undefined, await playable(req))
      res.json({ next })
    })
  )

  // The book to offer when this one ends: the next of its series. Up Next comes first, which the player sees to.
  r.get(
    '/listening/next-in-series/:workId',
    wrap(async (req, res) => {
      const workId = String(req.params.workId)
      const next = UUID.test(workId) ? await nextInSeries(me(req), await requestAccess(req), workId) : null
      if (!next) return void res.json({ next: null })
      const [work] = await worksJson(await loadForList([next.workId]), me(req), await requestAccess(req))
      res.json({ next: { ...next, work } })
    })
  )

  // ---- Playlists ----

  const own = async (req: Request) => {
    const id = String(req.params.id)
    if (!UUID.test(id)) return null
    return Playlist.findOne({ where: { id, userId: me(req) } })
  }

  const itemsOf = (playlistId: string) => PlaylistItem.findAll({ where: { playlistId }, order: [['position', 'ASC'], ['createdAt', 'ASC']] })

  const summary = (p: Playlist, books: number, contains?: boolean) => ({
    id: p.get('id'),
    name: p.get('name'),
    description: p.get('description') ?? null,
    books,
    ...(contains === undefined ? {} : { contains })
  })

  async function playlistJson(p: Playlist, req: Request) {
    const access = await requestAccess(req)
    const items = await itemsOf(p.get('id') as string)
    const visible = await filterVisibleWorkIds(access, items.map((i) => i.get('workId') as string))
    const works = await worksJson(await loadForList(visible), me(req), access)
    return { ...summary(p, works.length), works }
  }

  async function addTo(playlistId: string, workIds: string[]) {
    const existing = await itemsOf(playlistId)
    const have = new Set(existing.map((i) => i.get('workId') as string))
    let position = existing.length
    let added = 0
    for (const workId of workIds) {
      if (have.has(workId)) continue
      if (!(await audioHoldingOf(workId))) throw bad('Only audiobooks go on a playlist')
      await PlaylistItem.create({ playlistId, workId, position: position++ })
      have.add(workId)
      added++
    }
    return added
  }

  r.get(
    '/playlists',
    wrap(async (req, res) => {
      const lists = await Playlist.findAll({ where: { userId: me(req) }, order: [['name', 'ASC'], ['id', 'ASC']] })
      const workId = typeof req.query.workId === 'string' && UUID.test(req.query.workId) ? req.query.workId : null
      const ids = lists.map((l) => l.get('id') as string)
      const items = ids.length ? await PlaylistItem.findAll({ attributes: ['playlistId', 'workId'], where: { playlistId: { [Op.in]: ids } } }) : []
      const counts = new Map<string, number>()
      const holding = new Set<string>()
      for (const i of items) {
        const pid = i.get('playlistId') as string
        counts.set(pid, (counts.get(pid) ?? 0) + 1)
        if (workId && i.get('workId') === workId) holding.add(pid)
      }
      res.json({ playlists: lists.map((l) => summary(l, counts.get(l.get('id') as string) ?? 0, workId ? holding.has(l.get('id') as string) : undefined)) })
    })
  )

  r.post(
    '/playlists',
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { name?: unknown; description?: unknown; workIds?: unknown }
      const asked = body.workIds === undefined ? [] : uuidList(body.workIds, 200)
      // Keep the order given; leave out books that don't exist.
      const known = await worksExist(await filterVisibleWorkIds(await requestAccess(req), asked))
      const workIds = asked.filter((w) => known.has(w))
      const playlist = await Playlist.create({ userId: me(req), name: cleanName(body.name), description: typeof body.description === 'string' ? body.description.slice(0, 2000) : null })
      try {
        await addTo(playlist.get('id') as string, workIds)
      } catch (err) {
        await playlist.destroy()
        throw err
      }
      res.status(201).json(await playlistJson(playlist, req))
    })
  )

  r.get(
    '/playlists/:id',
    wrap(async (req, res) => {
      const p = await own(req)
      if (!p) return void res.status(404).json({ error: 'Playlist not found' })
      res.json(await playlistJson(p, req))
    })
  )

  // Rename, describe, or reorder ({ workIds } in the new order).
  r.patch(
    '/playlists/:id',
    wrap(async (req, res) => {
      const p = await own(req)
      if (!p) return void res.status(404).json({ error: 'Playlist not found' })
      const body = (req.body ?? {}) as { name?: unknown; description?: unknown; workIds?: unknown }
      if (body.name !== undefined) p.set('name', cleanName(body.name))
      if (body.description !== undefined) p.set('description', typeof body.description === 'string' && body.description.trim() ? body.description.slice(0, 2000) : null)
      await p.save()
      if (body.workIds !== undefined) {
        const order = uuidList(body.workIds)
        const rank = new Map(order.map((id, i) => [id, i]))
        const items = await itemsOf(p.get('id') as string)
        await renumber(items.slice().sort((a, b) => (rank.get(a.get('workId') as string) ?? order.length) - (rank.get(b.get('workId') as string) ?? order.length)))
      }
      res.json(await playlistJson(p, req))
    })
  )

  r.delete(
    '/playlists/:id',
    wrap(async (req, res) => {
      const p = await own(req)
      if (!p) return void res.status(404).json({ error: 'Playlist not found' })
      await PlaylistItem.destroy({ where: { playlistId: p.get('id') } })
      await p.destroy()
      res.status(204).end()
    })
  )

  r.put(
    '/playlists/:id/works/:workId',
    wrap(async (req, res) => {
      const p = await own(req)
      if (!p) return void res.status(404).json({ error: 'Playlist not found' })
      const workId = String(req.params.workId)
      if (!UUID.test(workId) || !(await canSeeWork(await requestAccess(req), workId))) return void res.status(404).json({ error: 'Book not found' })
      const added = await addTo(p.get('id') as string, [workId])
      res.status(added ? 201 : 200).json({ ok: true })
    })
  )

  r.delete(
    '/playlists/:id/works/:workId',
    wrap(async (req, res) => {
      const p = await own(req)
      if (!p) return void res.status(404).json({ error: 'Playlist not found' })
      await PlaylistItem.destroy({ where: { playlistId: p.get('id'), workId: String(req.params.workId) } })
      await renumber(await itemsOf(p.get('id') as string))
      res.status(204).end()
    })
  )

  // Play a playlist: its first book comes back to start now, the rest become Up Next.
  r.post(
    '/playlists/:id/play',
    wrap(async (req, res) => {
      const p = await own(req)
      if (!p) return void res.status(404).json({ error: 'Playlist not found' })
      const workIds = (await itemsOf(p.get('id') as string)).map((i) => i.get('workId') as string)
      await replaceQueue(me(req), await filterVisibleWorkIds(await requestAccess(req), workIds))
      res.json({ next: await advanceQueue(me(req), undefined, await playable(req)) })
    })
  )

  // ---- Player settings ----

  r.get(
    '/listening/settings',
    wrap(async (req, res) => {
      const workId = typeof req.query.workId === 'string' && UUID.test(req.query.workId) ? req.query.workId : null
      res.json(await settingsFor(me(req), workId))
    })
  )

  r.patch(
    '/listening/settings',
    wrap(async (req, res) => {
      await saveSettings(me(req), null, req.body)
      res.json(await settingsFor(me(req)))
    })
  )

  r.patch(
    '/listening/settings/:workId',
    wrap(async (req, res) => {
      const workId = String(req.params.workId)
      if (!UUID.test(workId) || !(await canSeeWork(await requestAccess(req), workId))) return void res.status(404).json({ error: 'Book not found' })
      await saveSettings(me(req), workId, req.body)
      res.json(await settingsFor(me(req), workId))
    })
  )

  return r
}
