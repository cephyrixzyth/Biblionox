import express, { type Request, type Router } from 'express'
import { canSeeFile, canSeeHolding, requestAccess } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { UUID } from '../ids.js'
import { BookGuide, BookTextFile } from '../model/index.js'
import { aiConfig, completer } from '../reading/ai.js'
import { askGuide, quizFrom } from '../reading/guide-ask.js'
import { ensureGuide, guideView, writeUpTo, type Place } from '../reading/guide.js'
import { audioPlace } from '../reading/guide-audio.js'
import { adminOnly, wrap } from './util.js'
import type { V2Services } from './v2.js'

const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

function placeOf(source: Record<string, unknown>): Place {
  const href = typeof source.href === 'string' && source.href.length <= 1000 ? source.href : null
  const page = num(source.page)
  return { href, within: num(source.within), fraction: num(source.fraction), page: page !== null && page >= 1 ? Math.floor(page) : null }
}

const yes = (v: unknown) => v === true || v === 'true' || v === '1' || v === 1

/**
 * The story so far and the guide to a book's characters and terms, as far as the reader's place
 * and no further: for an ebook or PDF file, and for an audiobook through the text of its ebook.
 * Off unless the server owner set up an AI service.
 */
export function guideRouter(services: V2Services): Router {
  const r = express.Router()
  const config = services.ai ?? aiConfig

  /** The read text of a file this person may open, or null with the reason it has none. */
  async function textOf(req: Request) {
    const fileId = String(req.params.id)
    if (!UUID.test(fileId) || !(await canSeeFile(await requestAccess(req), fileId))) return { status: 404 as const }
    const text = await BookTextFile.findOne({ where: { fileId } })
    return { status: 200 as const, text: text?.get('status') === 'done' && (text.get('passages') as number) > 0 ? text : null }
  }

  /** What a reader at `place` in this text may see. Looking never starts anything: a guide that hasn't been asked for stays unwritten. */
  async function look(text: BookTextFile, place: Place) {
    const guide = await BookGuide.findOne({ where: { textFileId: text.get('id') } })
    const stale = guide && new Date(guide.get('textIndexedAt') as Date).getTime() !== new Date(text.get('indexedAt') as Date).getTime()
    return guideView(stale ? null : guide, place)
  }

  /** The listener's place in the text of an audiobook's ebook, for a copy this person may play. */
  async function heard(req: Request, source: Record<string, unknown>) {
    const holdingId = String(req.params.id)
    const access = await requestAccess(req)
    if (!UUID.test(holdingId) || !(await canSeeHolding(access, holdingId))) return null
    return audioPlace(holdingId, num(source.position) ?? 0, { estimate: yes(source.estimate), mayOpen: (fileId) => canSeeFile(access, fileId) })
  }

  /** Why an audiobook has no recap: no ebook of it has been read, or its place would be an estimate nobody asked for. */
  const unplaced = (at: { text: BookTextFile | null }) => ({ configured: true, available: false, reason: at.text ? 'estimate' : 'noText' })

  r.get(
    '/holdings/:id/guide',
    requireUser,
    wrap(async (req, res) => {
      const at = await heard(req, req.query as Record<string, unknown>)
      if (!at) return void res.status(404).json({ error: 'No such audiobook' })
      if (!config()) return void res.json({ configured: false, available: false })
      if (!at.text || !at.how) return void res.json(unplaced(at))
      res.json({ configured: true, available: true, exact: at.how === 'readalong', ...(await look(at.text, at.place)) })
    })
  )

  r.post(
    '/holdings/:id/guide',
    express.json({ limit: '10kb' }),
    requireUser,
    wrap(async (req, res) => {
      if (req.user!.get('role') === 'guest') return void res.status(403).json({ error: 'Not allowed for this account' })
      const at = await heard(req, (req.body ?? {}) as Record<string, unknown>)
      if (!at) return void res.status(404).json({ error: 'No such audiobook' })
      const c = config()
      if (!c || !services.queue) return void res.status(409).json({ error: 'No AI service is set up on this server' })
      if (!at.text) return void res.status(409).json({ error: 'No ebook of this audiobook has had its text read' })
      if (!at.how) return void res.status(409).json({ error: 'This audiobook is not matched to its ebook; ask for an estimate' })
      const guide = await ensureGuide(BookGuide.sequelize!, at.text, c)
      await writeUpTo(services.queue, guide, at.place)
      res.status(202).json({ configured: true, available: true, exact: at.how === 'readalong', ...(await guideView(await guide.reload(), at.place)) })
    })
  )

  r.get(
    '/files/:id/guide',
    requireUser,
    wrap(async (req, res) => {
      const found = await textOf(req)
      if (found.status === 404) return void res.status(404).json({ error: 'No such file' })
      const c = config()
      if (!c) return void res.json({ configured: false, available: false })
      if (!found.text) return void res.json({ configured: true, available: false })
      res.json({ configured: true, available: true, ...(await look(found.text, placeOf(req.query as Record<string, unknown>))) })
    })
  )

  r.post(
    '/files/:id/guide',
    express.json({ limit: '10kb' }),
    requireUser,
    wrap(async (req, res) => {
      if (req.user!.get('role') === 'guest') return void res.status(403).json({ error: 'Not allowed for this account' })
      const found = await textOf(req)
      if (found.status === 404) return void res.status(404).json({ error: 'No such file' })
      const c = config()
      if (!c || !services.queue) return void res.status(409).json({ error: 'No AI service is set up on this server' })
      if (!found.text) return void res.status(409).json({ error: "This book's text has not been read yet" })
      const place = placeOf((req.body ?? {}) as Record<string, unknown>)
      const guide = await ensureGuide(BookGuide.sequelize!, found.text, c)
      await writeUpTo(services.queue, guide, place)
      res.status(202).json({ configured: true, available: true, ...(await guideView(await guide.reload(), place)) })
    })
  )

  /** The guide to a text, when it was written from the text as it is now. */
  async function guideOf(text: BookTextFile) {
    const guide = await BookGuide.findOne({ where: { textFileId: text.get('id') } })
    return guide && new Date(guide.get('textIndexedAt') as Date).getTime() === new Date(text.get('indexedAt') as Date).getTime() ? guide : null
  }
  /** Who is waiting for an answer: one at a time each, as every one costs the server's owner something. */
  const waiting = new Set<string>()

  // A question about the book so far, or a quiz on it. Answers are not kept.
  for (const kind of ['ask', 'quiz'] as const)
    for (const from of ['files', 'holdings'] as const)
      r.post(
        `/${from}/:id/guide/${kind}`,
        express.json({ limit: '30kb' }),
        requireUser,
        wrap(async (req, res) => {
          if (req.user!.get('role') === 'guest') return void res.status(403).json({ error: 'Not allowed for this account' })
          const body = (req.body ?? {}) as Record<string, unknown>
          let text: BookTextFile | null
          let place: Place
          if (from === 'files') {
            const found = await textOf(req)
            if (found.status === 404) return void res.status(404).json({ error: 'No such file' })
            text = found.text
            place = placeOf(body)
          } else {
            const at = await heard(req, body)
            if (!at) return void res.status(404).json({ error: 'No such audiobook' })
            if (at.text && !at.how) return void res.status(409).json({ error: 'This audiobook is not matched to its ebook; ask for an estimate' })
            text = at.text
            place = at.place
          }
          const c = config()
          if (!c) return void res.status(409).json({ error: 'No AI service is set up on this server' })
          if (!text) return void res.status(409).json({ error: "This book's text has not been read yet" })
          const me = req.user!.get('id') as string
          if (waiting.has(me)) return void res.status(429).json({ error: 'Wait for the answer to your last question' })
          waiting.add(me)
          const gone = new AbortController()
          res.on('close', () => gone.abort())
          try {
            const guide = await guideOf(text)
            if (kind === 'ask') res.json({ answer: await askGuide(guide, place, body, c, completer(c), gone.signal) })
            else res.json({ questions: await quizFrom(guide, place, c, completer(c), gone.signal) })
          } catch (err) {
            if (!gone.signal.aborted) throw err
          } finally {
            waiting.delete(me)
          }
        })
      )

  // Throws a book's guide away, so it is written afresh (after changing the model, say).
  r.delete(
    '/files/:id/guide',
    requireUser,
    adminOnly,
    wrap(async (req, res) => {
      const found = await textOf(req)
      if (found.status === 404) return void res.status(404).json({ error: 'No such file' })
      const guide = found.text ? await BookGuide.findOne({ where: { textFileId: found.text.get('id') } }) : null
      if (guide?.get('jobId')) await services.queue?.cancel(guide.get('jobId') as string).catch(() => undefined)
      await guide?.destroy()
      res.status(204).end()
    })
  )

  return r
}
