import express, { type Request, type Response, type Router } from 'express'
import { canSeeHolding, requestAccess, requireDownload } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { withClip } from '../audio/clip.js'
import { AUDIO_JOBS } from '../audio/jobs.js'
import { bookChapters, deleteKept, keptOriginals, saveChapters, silenceMap, tracksOf } from '../audio/tools.js'
import type { JobQueue } from '../jobs/queue.js'
import { Job } from '../model/index.js'
import { memberOnly, wrap } from './util.js'
import { UUID } from '../ids.js'


const jobJson = (j: Job) => ({
  id: j.get('id'),
  type: j.get('type'),
  status: j.get('status'),
  progress: j.get('progress'),
  error: j.get('error'),
  result: (j.get('state') as { result?: unknown })?.result ?? null,
  chapters: (j.get('state') as { chapters?: unknown })?.chapters ?? null,
  createdAt: j.get('createdAt'),
  finishedAt: j.get('finishedAt')
})

/**
 * Audio tools for a copy of an audiobook (/api/v2/holdings/:id/...): read lengths and chapters,
 * edit chapters, merge files into one M4B, split by chapter, and the pause map for skip silence.
 */
export function audioRouter(options: { queue?: JobQueue }): Router {
  const r = express.Router()
  const read = [express.json({ limit: '1mb' }), requireUser]
  const member = [...read, memberOnly]

  async function audioCopy(req: Request, res: Response) {
    const id = String(req.params.id)
    if (!UUID.test(id) || !(await canSeeHolding(await requestAccess(req), id))) return void res.status(404).json({ error: 'Copy not found' })
    try {
      const t = await tracksOf(id)
      if (!t.tracks.length) return void res.status(400).json({ error: 'This copy has no audio files' })
      return t
    } catch {
      return void res.status(404).json({ error: 'Copy not found' })
    }
  }

  async function start(res: Response, type: string, payload: Record<string, unknown>) {
    if (!options.queue) return void res.status(503).json({ error: 'Job queue is not running' })
    // One job of a kind per book at a time.
    const running = await Job.findAll({ where: { type, status: ['queued', 'running'] } })
    const same = running.find((j) => (j.get('payload') as { holdingId?: string }).holdingId === payload.holdingId)
    if (same) return void res.status(202).json(jobJson(same))
    res.status(202).json(jobJson(await options.queue.enqueue(type, payload)))
  }

  r.get(
    '/holdings/:id/chapters',
    ...read,
    wrap(async (req, res) => {
      const t = await audioCopy(req, res)
      if (!t) return
      res.json({
        duration: t.duration,
        lengthsKnown: t.tracks.every((x) => x.duration > 0),
        files: t.tracks.map((x) => ({ id: x.file.get('id'), name: String(x.file.get('path')).split(/[\\/]/).pop(), start: x.start, duration: x.duration })),
        chapters: bookChapters(t.tracks)
      })
    })
  )

  // A stretch of the book (?from=&to= in seconds) as one MP3, to keep or send to someone.
  r.get(
    '/holdings/:id/clip',
    ...read,
    requireDownload,
    wrap(async (req, res) => {
      const t = await audioCopy(req, res)
      if (!t) return
      await withClip(t.tracks, Number(req.query.from), Number(req.query.to), (file) =>
        new Promise<void>((resolve, reject) => {
          res.type('audio/mpeg').attachment('clip.mp3')
          res.sendFile(file, { headers: { 'Cache-Control': 'private, no-store' }, dotfiles: 'allow' }, (err) => (err && !res.headersSent ? reject(err) : resolve()))
        })
      )
    })
  )

  r.put(
    '/holdings/:id/chapters',
    ...member,
    wrap(async (req, res) => {
      const t = await audioCopy(req, res)
      if (!t) return
      const chapters = await saveChapters(String(req.params.id), (req.body ?? {}).chapters)
      res.json({ chapters })
    })
  )

  const tool = (pathName: string, type: string, pick: (b: Record<string, unknown>) => Record<string, unknown> = () => ({})) =>
    r.post(
      `/holdings/:id/${pathName}`,
      ...member,
      wrap(async (req, res) => {
        const t = await audioCopy(req, res)
        if (!t) return
        await start(res, type, { holdingId: String(req.params.id), ...pick((req.body ?? {}) as Record<string, unknown>) })
      })
    )

  const keep = (b: Record<string, unknown>) => ({ keepOriginals: b.keepOriginals !== false })
  tool('probe', AUDIO_JOBS.probe)
  tool('merge', AUDIO_JOBS.merge, (b) => ({ ...keep(b), bitrate: typeof b.bitrate === 'string' ? b.bitrate : undefined }))
  tool('split', AUDIO_JOBS.split, keep)
  tool('chapters/write', AUDIO_JOBS.writeChapters, keep)
  tool('chapters/detect', AUDIO_JOBS.detectChapters, (b) => ({
    noiseDb: typeof b.noiseDb === 'number' ? b.noiseDb : undefined,
    minSec: typeof b.minSec === 'number' ? b.minSec : undefined,
    minChapterSec: typeof b.minChapterSec === 'number' ? b.minChapterSec : undefined
  }))

  // The files audio tools replaced, kept beside the book: list, put back, delete for good.
  r.get(
    '/holdings/:id/originals',
    ...member,
    wrap(async (req, res) => {
      if (!(await audioCopy(req, res))) return
      res.json({ originals: await keptOriginals(String(req.params.id)) })
    })
  )
  r.delete(
    '/holdings/:id/originals/:set',
    ...member,
    wrap(async (req, res) => {
      if (!(await audioCopy(req, res))) return
      await deleteKept(String(req.params.id), String(req.params.set))
      res.status(204).end()
    })
  )
  r.post(
    '/holdings/:id/originals/:set/restore',
    ...member,
    wrap(async (req, res) => {
      if (!(await audioCopy(req, res))) return
      await start(res, AUDIO_JOBS.restore, { holdingId: String(req.params.id), set: String(req.params.set) })
    })
  )

  // The pause map players use to skip silence. Any listener can ask for it to be made.
  r.get(
    '/holdings/:id/silences',
    ...read,
    wrap(async (req, res) => {
      const t = await audioCopy(req, res)
      if (!t) return
      const silences = await silenceMap(String(req.params.id))
      if (silences) return void res.json({ ready: true, silences })
      res.json({ ready: false, silences: [] })
    })
  )
  r.post(
    '/holdings/:id/silences',
    ...read,
    wrap(async (req, res) => {
      const t = await audioCopy(req, res)
      if (!t) return
      if (await silenceMap(String(req.params.id))) return void res.json({ ready: true })
      await start(res, AUDIO_JOBS.silences, { holdingId: String(req.params.id) })
    })
  )

  // Status of an audio tool job; other jobs stay on the admin jobs list.
  r.get(
    '/audio-jobs/:id',
    ...read,
    wrap(async (req, res) => {
      const id = String(req.params.id)
      const job = UUID.test(id) ? await Job.findByPk(id) : null
      if (!job || !String(job.get('type')).startsWith('audio.')) return void res.status(404).json({ error: 'Job not found' })
      res.json(jobJson(job))
    })
  )

  return r
}
