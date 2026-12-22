import express, { type Request, type Router } from 'express'
import { canSeeFile, canSeeWork, requestAccess, requireDownload } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import { File, Job, ReadAlong, Work } from '../model/index.js'
import type { AlignerClient } from '../readalong/client.js'
import { type OverlayPlan, readEpub, writeOverlayEpub } from '../readalong/export.js'
import { offload } from '../jobs/offload.js'
import { remoteJobId } from '../readalong/jobs.js'
import { audioFilesOf, inputKeyFor, loadPayload, pickInputs } from '../readalong/store.js'
import type { V2Services } from './v2.js'
import { adminOnly, wrap } from './util.js'
import { UUID } from '../ids.js'

export const READALONG_JOB = 'readalong.align'


export type ReadAlongState = 'queued' | 'aligning' | 'paused' | 'failed' | 'cancelled' | 'ready' | 'stale'

/** Whether the files still match what was aligned. */
async function currentInputKey(row: ReadAlong): Promise<string | null> {
  const text = await File.findByPk(row.get('textFileId') as string)
  if (!text) return null
  return inputKeyFor(text, await audioFilesOf(row.get('audioHoldingId') as string))
}

export async function readAlongJson(row: ReadAlong) {
  const job = row.get('jobId') ? await Job.findByPk(row.get('jobId') as string) : null
  const jobStatus = job?.get('status') as string | undefined
  const active = jobStatus && ['queued', 'running', 'paused'].includes(jobStatus)
  let state: ReadAlongState
  if (active) state = jobStatus === 'running' ? 'aligning' : (jobStatus as ReadAlongState)
  else if (row.get('status') === 'ready') state = (await currentInputKey(row)) === row.get('inputKey') ? 'ready' : 'stale'
  else state = jobStatus === 'cancelled' ? 'cancelled' : 'failed'
  return {
    id: row.get('id') as string,
    workId: row.get('workId') as string,
    textFileId: row.get('textFileId') as string,
    audioHoldingId: row.get('audioHoldingId') as string,
    audioFileIds: row.get('audioFileIds') as string[],
    language: row.get('language') as string,
    model: row.get('model') as string | null,
    state,
    /** True once a sync map exists; an older map stays usable while a new one is made. */
    hasMap: !!row.get('data'),
    stage: active ? (row.get('stage') as string | null) : null,
    progress: active ? (row.get('progress') as number) : row.get('status') === 'ready' ? 1 : 0,
    error: state === 'failed' ? ((job?.get('error') as string | null) ?? 'The alignment did not finish') : null,
    stats: row.get('stats'),
    jobId: row.get('jobId') as string | null,
    updatedAt: row.get('updatedAt')
  }
}

/** Read-along: list, create and follow alignments, fetch sync maps and export EPUB 3 overlays. */
export function readAlongRouter(services: V2Services & { aligner?: AlignerClient | null }): Router {
  const r = express.Router()
  const signedIn = [express.json({ limit: '100kb' }), requireUser]
  const admin = [...signedIn, adminOnly]
  // Read-alongs of books this person can't see don't exist for them.
  const byId = async (req: Request, id: string) => {
    const row = UUID.test(id) ? await ReadAlong.findByPk(id) : null
    return row && (await canSeeWork(await requestAccess(req), row.get('workId') as string)) ? row : null
  }

  r.get(
    '/readalong/service',
    ...signedIn,
    wrap(async (req, res) => {
      const aligner = services.aligner
      if (!aligner) return void res.json({ configured: false, reachable: false })
      // Only admins see whether the service answers; it costs a request.
      if (req.user!.get('role') !== 'admin') return void res.json({ configured: true })
      try {
        const h = await aligner.health()
        res.json({ configured: true, reachable: true, busy: h.busy, version: h.version })
      } catch (err) {
        res.json({ configured: true, reachable: false, error: (err as Error).message })
      }
    })
  )

  r.get(
    '/works/:id/readalongs',
    ...signedIn,
    wrap(async (req, res) => {
      const workId = String(req.params.id)
      if (!UUID.test(workId) || !(await canSeeWork(await requestAccess(req), workId))) return void res.status(404).json({ error: 'Not found' })
      const rows = await ReadAlong.findAll({ where: { workId }, order: [['createdAt', 'ASC']] })
      res.json({ configured: !!services.aligner, readAlongs: await Promise.all(rows.map(readAlongJson)) })
    })
  )

  // Starts (or restarts) aligning an EPUB of the work with one of its audiobooks.
  r.post(
    '/works/:id/readalongs',
    ...admin,
    wrap(async (req, res) => {
      if (!services.queue) throw new Error('Job queue is not running')
      if (!services.aligner) throw new Error('Read-along is not set up: start the alignment service and set ALIGNER_URL')
      const workId = String(req.params.id)
      if (!UUID.test(workId) || !(await Work.findByPk(workId))) return void res.status(404).json({ error: 'Not found' })
      const b = (req.body ?? {}) as { textFileId?: string; audioHoldingId?: string; language?: string }
      const inputs = await pickInputs(workId, {
        textFileId: typeof b.textFileId === 'string' ? b.textFileId : undefined,
        audioHoldingId: typeof b.audioHoldingId === 'string' ? b.audioHoldingId : undefined,
        language: typeof b.language === 'string' ? b.language.slice(0, 35) : undefined
      })
      const key = inputKeyFor(inputs.textFile, inputs.audioFiles)
      const pair = { textFileId: inputs.textFile.get('id'), audioHoldingId: inputs.audioHolding.get('id') }
      let row = await ReadAlong.findOne({ where: pair })
      if (row) {
        const current = await readAlongJson(row)
        if (['queued', 'aligning', 'paused'].includes(current.state)) return void res.status(409).json({ error: 'This read-along is already being made', readAlong: current })
        await row.update({ inputKey: key, language: inputs.language, audioFileIds: inputs.audioFiles.map((f) => f.get('id')), stage: null, progress: 0 })
      } else {
        row = await ReadAlong.create({
          ...pair,
          workId,
          audioFileIds: inputs.audioFiles.map((f) => f.get('id')),
          status: 'pending',
          language: inputs.language,
          inputKey: key,
          createdBy: req.user!.get('id')
        })
      }
      const job = await services.queue.enqueue(READALONG_JOB, { readAlongId: row.get('id') })
      await row.update({ jobId: job.get('id') })
      res.status(202).json(await readAlongJson(row))
    })
  )

  r.get(
    '/readalongs/:id',
    ...signedIn,
    wrap(async (req, res) => {
      const row = await byId(req, String(req.params.id))
      if (!row) return void res.status(404).json({ error: 'Not found' })
      res.json(await readAlongJson(row))
    })
  )

  // The sync map, with the audio file each track is, so players can turn times into positions.
  r.get(
    '/readalongs/:id/map',
    ...signedIn,
    wrap(async (req, res) => {
      const row = await byId(req, String(req.params.id))
      if (!row || !row.get('data')) return void res.status(404).json({ error: 'Not found' })
      const etag = `"${String(row.get('inputKey')).slice(0, 16)}-${new Date(row.get('updatedAt') as Date).getTime()}"`
      res.setHeader('ETag', etag)
      res.setHeader('Cache-Control', 'private, no-cache')
      if (req.headers['if-none-match'] === etag) return void res.status(304).end()
      const payload = loadPayload(row)!
      res.json({
        id: row.get('id'),
        textFileId: row.get('textFileId'),
        audioHoldingId: row.get('audioHoldingId'),
        audioFileIds: row.get('audioFileIds'),
        map: payload.map
      })
    })
  )

  // An EPUB 3 with media overlays and the audio inside, for reading apps that play read-alongs.
  r.get(
    '/readalongs/:id/epub',
    ...signedIn,
    requireDownload,
    wrap(async (req, res) => {
      const row = await byId(req, String(req.params.id))
      const payload = row ? loadPayload(row) : null
      if (!row || !payload) return void res.status(404).json({ error: 'Not found' })
      const text = await File.findByPk(row.get('textFileId') as string)
      const ids = row.get('audioFileIds') as string[]
      const audio = await Promise.all(ids.map((id) => File.findByPk(id)))
      if (!text || audio.some((a) => !a)) return void res.status(409).json({ error: 'A file of this read-along is no longer in the library' })
      const access = await requestAccess(req)
      if (!(await Promise.all([text.get('id') as string, ...ids].map((id) => canSeeFile(access, id)))).every(Boolean)) {
        return void res.status(404).json({ error: 'Not found' })
      }
      if ((await currentInputKey(row)) !== row.get('inputKey')) return void res.status(409).json({ error: 'The input files changed. Run alignment again before exporting.' })
      // Unpacking the book and adding the sentence marks is heavy, so it runs on the helper thread.
      const plan = await offload<OverlayPlan>('readalong/export', 'planOverlayEpub', [
        await readEpub(text.get('path') as string),
        payload,
        audio.map((a, i) => ({ path: a!.get('path') as string, name: `${String(i + 1).padStart(4, '0')}${(/\.[^.\\/]+$/.exec(a!.get('path') as string)?.[0] ?? '.mp3').toLowerCase()}` }))
      ])
      const work = await Work.findByPk(row.get('workId') as string)
      const name = `${String(work?.get('title') ?? 'Book').replace(/[^\p{L}\p{N} ,.'-]+/gu, '').trim() || 'Book'} (read-along).epub`
      res.setHeader('Content-Type', 'application/epub+zip')
      res.setHeader('Content-Disposition', `attachment; filename="read-along.epub"; filename*=UTF-8''${encodeURIComponent(name)}`)
      await writeOverlayEpub(plan, res)
    })
  )

  r.delete(
    '/readalongs/:id',
    ...admin,
    wrap(async (req, res) => {
      const row = await byId(req, String(req.params.id))
      if (!row) return void res.status(404).json({ error: 'Not found' })
      const jobId = row.get('jobId') as string | null
      if (jobId) await services.queue?.cancel(jobId)
      await services.aligner?.remove(remoteJobId(row)).catch(() => undefined)
      await row.destroy()
      res.json({ deleted: true })
    })
  )

  return r
}
