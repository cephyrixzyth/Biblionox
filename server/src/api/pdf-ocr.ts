import { rm } from 'node:fs/promises'
import path from 'node:path'
import express, { type Request, type Router } from 'express'
import type { Sequelize } from 'sequelize'
import { canSeeFile, requestAccess, requireDownload } from '../auth/access.js'
import { requireUser } from '../auth/index.js'
import type { JobQueue } from '../jobs/queue.js'
import { File, Setting } from '../model/index.js'
import { configuredPdfOcr, type PdfOcrOptions, type PdfOcrPayload } from '../ocr/jobs.js'
import { artifactIsCurrent, isPdf, ocrFile, PDF_OCR_JOB, pdfInputKey, pdfOcrRecord, pdfOcrSetting, UUID } from '../ocr/store.js'
import { adminOnly, wrap } from './util.js'

const active = (status: unknown) => ['queued', 'running', 'paused'].includes(String(status))
const route = '/files/:id/ocr'

export function pdfOcrRouter(sequelize: Sequelize, queue?: JobQueue, options: PdfOcrOptions = configuredPdfOcr()): Router {
  const r = express.Router()
  const admin = [requireUser, adminOnly, express.json({ limit: '4kb' })]
  const sourceFor = async (req: Request) => {
    const id = String(req.params.id)
    if (!UUID.test(id) || !(await canSeeFile(await requestAccess(req), id))) return null
    const file = await File.findByPk(id)
    return file && isPdf(file) ? file : null
  }

  r.get(route, requireUser, wrap(async (req, res) => {
    const file = await sourceFor(req)
    if (!file) return void res.status(404).json({ error: 'PDF not found' })
    const id = file.get('id') as string
    const controls = req.user!.get('role') === 'admin' && !req.user!.get('kidsMode')
    const { pointer, job } = await pdfOcrRecord(id)
    const ready = !!job && await artifactIsCurrent(file, job, options.directory)
    const promoted = ready && pointer?.promoted === true
    const readUrl = promoted ? `/api/v2/files/${id}/ocr/read?revision=${pointer.jobId}` : null
    if (!controls) return void res.json({ promoted, readUrl })
    const state = job?.get('state') as { pages?: number; passages?: number } | undefined
    const status = job?.get('status') as string | undefined
    res.json({
      enabled: !!(queue && options.worker),
      status: status === 'done' && !ready ? 'stale' : status ?? 'idle',
      jobId: job?.get('id') ?? null, promoted, readUrl, pages: state?.pages ?? null,
      passages: state?.passages ?? null, error: status === 'failed' ? job?.get('error') : null
    })
  }))

  r.post(route, ...admin, wrap(async (req, res) => {
    const file = await sourceFor(req)
    if (!file) return void res.status(404).json({ error: 'PDF not found' })
    if (!queue || !options.worker) return void res.status(503).json({ error: 'The optional PDF OCR worker is disabled' })
    const language = req.body?.language ?? 'eng'
    if (typeof language !== 'string' || !/^[a-z]{3}(?:\+[a-z]{3}){0,3}$/.test(language)) throw new Error('Use up to four three-letter OCR language codes')
    const payload: PdfOcrPayload = { fileId: file.get('id') as string, sourceKey: await pdfInputKey(file), requestedBy: req.user!.get('id') as string, language }
    const selected = await sequelize.transaction(async (transaction) => {
      const { row, job } = await pdfOcrRecord(payload.fileId, transaction)
      if (job && (active(job.get('status')) || (await artifactIsCurrent(file, job, options.directory)))) return { job, previous: null }
      const next = await queue.enqueue(PDF_OCR_JOB, payload, { transaction })
      const value = JSON.stringify({ jobId: next.get('id'), promoted: false })
      if (row) await row.update({ value }, { transaction })
      else await Setting.create({ key: pdfOcrSetting(payload.fileId), value }, { transaction })
      return { job: next, previous: (job?.get('id') as string | undefined) ?? null }
    })
    if (selected.previous) await rm(path.dirname(ocrFile(options.directory, selected.previous, 'searchable.pdf')), { recursive: true, force: true }).catch(() => undefined)
    res.status(202).json({ jobId: selected.job.get('id') })
  }))

  r.post(route + '/cancel', ...admin, wrap(async (req, res) => {
    const file = await sourceFor(req)
    if (!file) return void res.status(404).json({ error: 'PDF not found' })
    const { job } = await pdfOcrRecord(file.get('id') as string)
    if (!job || !queue || !(await queue.cancel(job.get('id') as string))) return void res.status(409).json({ error: 'No active PDF OCR job' })
    res.status(204).end()
  }))

  r.post(route + '/promote', ...admin, wrap(async (req, res) => {
    const file = await sourceFor(req)
    if (!file) return void res.status(404).json({ error: 'PDF not found' })
    const promoted = req.body?.promoted ?? true
    if (typeof promoted !== 'boolean') throw new Error('Choose whether the reader should use the searchable PDF')
    const updated = await sequelize.transaction(async (transaction) => {
      const { row, pointer, job } = await pdfOcrRecord(file.get('id') as string, transaction)
      if (!row || !pointer || !job || !(await artifactIsCurrent(file, job, options.directory))) return false
      await row.update({ value: JSON.stringify({ ...pointer, promoted }) }, { transaction })
      return true
    })
    if (!updated) return void res.status(409).json({ error: 'No current searchable PDF' })
    res.json({ promoted })
  }))

  for (const kind of ['read', 'download'] as const) {
    r.get(route + '/' + kind, requireUser, ...(kind === 'download' ? [requireDownload] : []), wrap(async (req, res) => {
      const file = await sourceFor(req)
      if (!file) return void res.status(404).json({ error: 'PDF not found' })
      const { pointer, job } = await pdfOcrRecord(file.get('id') as string)
      if (!pointer || !job || (kind === 'read' && !pointer.promoted) || !(await artifactIsCurrent(file, job, options.directory))) {
        return void res.status(404).json({ error: 'No current searchable PDF' })
      }
      if (kind === 'download') res.attachment('searchable.pdf')
      res.type('pdf').sendFile(ocrFile(options.directory, pointer.jobId, 'searchable.pdf'), { dotfiles: 'allow', headers: { 'Cache-Control': 'private, no-store' } })
    }))
  }
  return r
}
