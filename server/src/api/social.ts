import express, { type NextFunction, type Request, type Response, type Router } from 'express'
import { requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import { cleanZone } from '../journal/stats.js'
import { evaluate } from '../social/achievements.js'
import { feed } from '../social/feed.js'
import { follow, followList, others, profileOf, saveProfile, setSocialEnabled, socialEnabled, unfollow } from '../social/people.js'
import { addComment, comments, editComment, like, removeComment, unlike } from '../social/reactions.js'
import { recommend, recommendations, removeRecommendation } from '../social/recommend.js'
import { addPick, removePick, savePlan, startPick, vote } from '../social/club.js'
import { passages } from '../social/passages.js'
import { taste } from '../social/taste.js'
import { addNote, endGroup, groupDetail, groups, inviteMore, join, leave, removeNote, startGroup } from '../social/together.js'
import { adminOnly, memberOnly, wrap } from './util.js'

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const me = (req: Request) => req.user!.get('id') as string
const id = (req: Request) => {
  const v = String(req.params.id)
  if (!UUID.test(v)) throw Object.assign(new Error('Not found'), { name: 'NotFound' })
  return v
}
const ids = (v: unknown): string[] => {
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v]
  if (!list.every((x) => typeof x === 'string' && UUID.test(x))) throw bad('userIds must be a list of account ids')
  return list as string[]
}

/** Kids mode keeps to a person's own reading: no feed, no groups, nothing sent. */
function notKids(req: Request, res: Response, next: NextFunction) {
  if (req.user!.get('kidsMode')) return void res.status(403).json({ error: 'Turn off kids mode first' })
  next()
}

/**
 * Sharing between the people on this server (/api/v2/social) and each person's achievements
 * (/api/v2/achievements). Everything listed is cut down to the books the person asking may see.
 */
export function socialRouter(): Router {
  const r = express.Router()
  r.use(['/social', '/achievements'], express.json({ limit: '64kb' }), requireUser)

  r.get(
    '/achievements',
    wrap(async (req, res) => {
      const given = typeof req.query.tz === 'string' && req.query.tz ? cleanZone(req.query.tz) : null
      // Remembered, so the daily check counts this person's days the way their own clock does.
      const zone = given ? (await saveProfile(me(req), { timeZone: given })).timeZone! : ((await profileOf(me(req))).timeZone ?? 'UTC')
      res.json(await evaluate(me(req), zone))
    })
  )

  r.put(
    '/admin/social',
    express.json({ limit: '4kb' }),
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const { enabled } = (req.body ?? {}) as { enabled?: unknown }
      if (typeof enabled !== 'boolean') throw bad('enabled must be true or false')
      await setSocialEnabled(enabled)
      res.locals.activity = enabled ? 'Sharing between people turned on' : 'Sharing between people turned off'
      res.json({ enabled })
    })
  )

  r.get(
    '/social',
    wrap(async (req, res) => {
      const { share, shareHighlights } = await profileOf(me(req))
      res.json({ enabled: await socialEnabled(), share, shareHighlights })
    })
  )

  r.use('/social', (req, res, next) => {
    socialEnabled().then((on) => (on ? next() : void res.status(403).json({ error: 'Sharing is turned off on this server' })), next)
  })

  r.patch(
    '/social',
    notKids,
    wrap(async (req, res) => {
      const { share, shareHighlights } = (req.body ?? {}) as { share?: unknown; shareHighlights?: unknown }
      if (share === undefined && shareHighlights === undefined) throw bad('share must be true or false')
      for (const v of [share, shareHighlights]) if (v !== undefined && typeof v !== 'boolean') throw bad('share must be true or false')
      const now = await saveProfile(me(req), { share: share as boolean | undefined, shareHighlights: shareHighlights as boolean | undefined })
      res.json({ enabled: true, share: now.share, shareHighlights: now.shareHighlights })
    })
  )

  r.get(
    '/social/people',
    memberOnly,
    wrap(async (req, res) => {
      res.json({ people: await others(me(req)) })
    })
  )

  r.get(
    '/social/feed',
    notKids,
    wrap(async (req, res) => {
      const before = typeof req.query.before === 'string' ? new Date(req.query.before) : undefined
      if (before && Number.isNaN(before.getTime())) throw bad("before isn't a date")
      res.json(await feed(await requestAccess(req), { before, limit: Number(req.query.limit) || undefined, following: req.query.only === 'following' }))
    })
  )

  r.get(
    '/social/holdings/:id/passages',
    notKids,
    wrap(async (req, res) => {
      res.json({ passages: await passages(await requestAccess(req), id(req)) })
    })
  )

  // A line of the activity list is named by its key; one the person may not see answers 404.
  const key = (req: Request) => String(req.params.key).slice(0, 120)
  const isAdmin = (req: Request) => req.user!.get('role') === 'admin'

  r.put(
    '/social/feed/:key/like',
    memberOnly,
    wrap(async (req, res) => {
      res.json(await like(req.user!, await requestAccess(req), key(req)))
    })
  )

  r.delete(
    '/social/feed/:key/like',
    notKids,
    wrap(async (req, res) => {
      await unlike(me(req), key(req))
      res.status(204).end()
    })
  )

  r.get(
    '/social/feed/:key/comments',
    notKids,
    wrap(async (req, res) => {
      res.json({ comments: await comments(await requestAccess(req), key(req), isAdmin(req)) })
    })
  )

  r.post(
    '/social/feed/:key/comments',
    memberOnly,
    wrap(async (req, res) => {
      res.status(201).json(await addComment(req.user!, await requestAccess(req), key(req), (req.body as { text?: unknown } | undefined)?.text, (req.body as { replyTo?: unknown } | undefined)?.replyTo))
    })
  )

  r.patch(
    '/social/comments/:id',
    memberOnly,
    wrap(async (req, res) => {
      res.json(await editComment(req.user!, await requestAccess(req), id(req), (req.body as { text?: unknown } | undefined)?.text))
    })
  )

  r.delete(
    '/social/comments/:id',
    notKids,
    wrap(async (req, res) => {
      if (!(await removeComment(me(req), id(req), isAdmin(req)))) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
    })
  )

  r.get(
    '/social/following',
    notKids,
    wrap(async (req, res) => {
      res.json({ people: await followList(me(req)) })
    })
  )

  r.put(
    '/social/following/:id',
    memberOnly,
    wrap(async (req, res) => {
      await follow(req.user!, id(req))
      res.status(204).end()
    })
  )

  r.delete(
    '/social/following/:id',
    notKids,
    wrap(async (req, res) => {
      await unfollow(me(req), id(req))
      res.status(204).end()
    })
  )

  // Kids mode may read what was recommended (cut down to what it may see) but not send.
  r.get(
    '/social/people/:id/taste',
    memberOnly,
    wrap(async (req, res) => {
      res.json(await taste(await requestAccess(req), id(req)))
    })
  )

  r.get(
    '/social/recommendations',
    wrap(async (req, res) => {
      const all = await recommendations(await requestAccess(req))
      res.json(req.user!.get('kidsMode') ? { received: all.received, sent: [] } : all)
    })
  )

  r.post(
    '/social/recommendations',
    memberOnly,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { workId?: unknown; toUserIds?: unknown; note?: unknown }
      if (typeof b.workId !== 'string' || !UUID.test(b.workId)) throw bad('workId is needed')
      if (b.note !== undefined && b.note !== null && typeof b.note !== 'string') throw bad('note must be text')
      const sent = await recommend(req.user!, await requestAccess(req), { workId: b.workId, toUserIds: ids(b.toUserIds), note: b.note as string | null | undefined })
      res.status(201).json({ sent })
    })
  )

  r.delete(
    '/social/recommendations/:id',
    wrap(async (req, res) => {
      if (!(await removeRecommendation(me(req), id(req)))) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
    })
  )

  r.use('/social/together', notKids)

  r.get(
    '/social/together',
    wrap(async (req, res) => {
      res.json({ groups: await groups(await requestAccess(req)) })
    })
  )

  r.post(
    '/social/together',
    memberOnly,
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { workId?: unknown; name?: unknown; userIds?: unknown }
      if (typeof b.workId !== 'string' || !UUID.test(b.workId)) throw bad('workId is needed')
      if (b.name !== undefined && b.name !== null && typeof b.name !== 'string') throw bad('name must be text')
      const groupId = await startGroup(req.user!, await requestAccess(req), { workId: b.workId, name: b.name as string | null | undefined, userIds: ids(b.userIds) })
      res.status(201).json(await groupDetail(await requestAccess(req), groupId))
    })
  )

  r.delete(
    '/social/together/notes/:id',
    wrap(async (req, res) => {
      if (!(await removeNote(me(req), id(req)))) return void res.status(404).json({ error: 'Not found' })
      res.status(204).end()
    })
  )

  // The vote on the next book. Every answer is the group as it now stands.
  r.put(
    '/social/together/picks/:id/vote',
    wrap(async (req, res) => {
      const on = (req.body as { vote?: unknown } | undefined)?.vote
      if (typeof on !== 'boolean') throw bad('vote must be true or false')
      const access = await requestAccess(req)
      res.json(await groupDetail(access, await vote(access, id(req), on)))
    })
  )

  r.post(
    '/social/together/picks/:id/start',
    memberOnly,
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      res.status(201).json(await groupDetail(access, await startPick(req.user!, access, id(req))))
    })
  )

  r.delete(
    '/social/together/picks/:id',
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      res.json(await groupDetail(access, await removePick(access, id(req))))
    })
  )

  r.post(
    '/social/together/:id/picks',
    wrap(async (req, res) => {
      const workId = (req.body as { workId?: unknown } | undefined)?.workId
      if (typeof workId !== 'string' || !UUID.test(workId)) throw bad('workId is needed')
      const access = await requestAccess(req)
      await addPick(access, id(req), workId)
      res.status(201).json(await groupDetail(access, id(req)))
    })
  )

  r.patch(
    '/social/together/:id/plan',
    wrap(async (req, res) => {
      const access = await requestAccess(req)
      await savePlan(req.user!, access, id(req), (req.body ?? {}) as object)
      res.json(await groupDetail(access, id(req)))
    })
  )

  r.get(
    '/social/together/:id',
    wrap(async (req, res) => {
      res.json(await groupDetail(await requestAccess(req), id(req)))
    })
  )

  r.post(
    '/social/together/:id/join',
    wrap(async (req, res) => {
      await join(await requestAccess(req), id(req))
      res.json(await groupDetail(await requestAccess(req), id(req)))
    })
  )

  r.post(
    '/social/together/:id/leave',
    wrap(async (req, res) => {
      await leave(await requestAccess(req), id(req))
      res.status(204).end()
    })
  )

  r.post(
    '/social/together/:id/invite',
    memberOnly,
    wrap(async (req, res) => {
      await inviteMore(req.user!, await requestAccess(req), id(req), ids((req.body as { userIds?: unknown } | undefined)?.userIds))
      res.json(await groupDetail(await requestAccess(req), id(req)))
    })
  )

  r.post(
    '/social/together/:id/notes',
    wrap(async (req, res) => {
      const noteId = await addNote(await requestAccess(req), id(req), (req.body ?? {}) as { text: unknown; fraction?: unknown })
      res.status(201).json({ id: noteId })
    })
  )

  r.delete(
    '/social/together/:id',
    wrap(async (req, res) => {
      await endGroup(req.user!, id(req))
      res.status(204).end()
    })
  )

  return r
}
