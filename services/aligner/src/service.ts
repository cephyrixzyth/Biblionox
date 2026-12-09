import type { AlignJobStatus, AlignRequest, AlignResult, AlignStage } from '@biblionox/sdk'
import { timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { overallProgress, removeJobDir, runPipeline, type PipelineOptions } from './pipeline.js'

export interface ServiceOptions extends PipelineOptions {
  /** Shared secret the server sends as a Bearer token. Unset means no check (local use only). */
  token?: string
  version?: string
}

interface Job {
  request: AlignRequest
  status: AlignJobStatus
  controller: AbortController
  result?: AlignResult
}

const MAX_BODY = 1024 * 1024

function send(res: ServerResponse, code: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) })
  res.end(text)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_BODY) throw new Error('Request too large')
    chunks.push(c as Buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

function validRequest(b: unknown): AlignRequest {
  const r = b as Partial<AlignRequest>
  if (!r || typeof r.id !== 'string' || !/^[\w.-]{1,120}$/.test(r.id)) throw new Error('id must be 1 to 120 letters, digits, dots, dashes or underscores')
  if (typeof r.epubPath !== 'string' || !r.epubPath) throw new Error('epubPath is needed')
  if (!Array.isArray(r.audioPaths) || !r.audioPaths.length || !r.audioPaths.every((p) => typeof p === 'string' && p)) throw new Error('audioPaths must list at least one file')
  if (r.audioPaths.length > 2000) throw new Error('At most 2000 audio files per book')
  const language = typeof r.language === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(r.language) ? r.language : 'en'
  for (const p of [r.epubPath, ...r.audioPaths]) if (!existsSync(p)) throw new Error(`File not found on the alignment service: ${p}`)
  return { id: r.id, epubPath: r.epubPath, audioPaths: r.audioPaths, language, model: typeof r.model === 'string' ? r.model : undefined }
}

/**
 * The alignment service: a small HTTP control process that runs one book at a time, each stage
 * as a child process. The Biblionox server never runs speech models itself.
 */
export class AlignerService {
  private jobs = new Map<string, Job>()
  private queue: string[] = []
  private active: string | null = null

  constructor(private readonly opts: ServiceOptions) {}

  status(id: string): AlignJobStatus | null {
    return this.jobs.get(id)?.status ?? null
  }

  submit(request: AlignRequest): AlignJobStatus {
    const existing = this.jobs.get(request.id)
    // The same id again: report the job, unless it ended badly, in which case try again.
    if (existing && !['failed', 'cancelled'].includes(existing.status.status)) return existing.status
    const job: Job = {
      request,
      controller: new AbortController(),
      status: { id: request.id, status: 'queued', stage: null, progress: 0, error: null }
    }
    this.jobs.set(request.id, job)
    this.queue.push(request.id)
    queueMicrotask(() => this.next())
    return job.status
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id)
    if (!job || !['queued', 'running'].includes(job.status.status)) return false
    job.status.status = 'cancelled'
    this.queue = this.queue.filter((q) => q !== id)
    job.controller.abort()
    return true
  }

  async remove(id: string) {
    this.cancel(id)
    this.jobs.delete(id)
    await removeJobDir(this.opts.workDir, id)
  }

  result(id: string): AlignResult | null {
    return this.jobs.get(id)?.result ?? null
  }

  get busy() {
    return this.active !== null
  }

  /** Waits until nothing is queued or running (for tests). */
  async idle() {
    while (this.active || this.queue.length) await new Promise((r) => setTimeout(r, 10))
  }

  private next(): void {
    if (this.active) return
    const id = this.queue.shift()
    if (!id) return
    const job = this.jobs.get(id)
    if (!job || job.status.status !== 'queued') return this.next()
    this.active = id
    job.status.status = 'running'
    const onProgress = (stage: AlignStage, fraction: number) => {
      job.status.stage = stage
      job.status.progress = Math.round(overallProgress(stage, fraction) * 1000) / 1000
    }
    runPipeline(job.request, this.opts, job.controller.signal, onProgress)
      .then((result) => {
        if (job.status.status !== 'running') return
        job.result = result
        job.status.status = 'done'
        job.status.progress = 1
      })
      .catch((err: Error) => {
        if (job.status.status !== 'running') return
        job.status.status = 'failed'
        job.status.error = err.message
        this.opts.log?.(`${id} failed: ${err.message}`)
      })
      .finally(() => {
        this.active = null
        this.next()
      })
  }

  private authorised(req: IncomingMessage): boolean {
    if (!this.opts.token) return true
    const got = Buffer.from(String(req.headers.authorization ?? ''))
    const want = Buffer.from(`Bearer ${this.opts.token}`)
    return got.length === want.length && timingSafeEqual(got, want)
  }

  async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://aligner')
    const parts = url.pathname.split('/').filter(Boolean)
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(res, 200, { status: 'ok', version: this.opts.version ?? null, busy: this.busy, queued: this.queue.length })
      }
      if (!this.authorised(req)) return send(res, 401, { error: 'Wrong or missing token' })
      if (parts[0] !== 'jobs') return send(res, 404, { error: 'Not found' })
      if (req.method === 'POST' && parts.length === 1) return send(res, 202, this.submit(validRequest(await readJson(req))))
      const id = parts[1]
      const job = id ? this.jobs.get(id) : undefined
      if (req.method === 'DELETE' && parts.length === 2) {
        await this.remove(id)
        return send(res, 200, { removed: true })
      }
      if (!job) return send(res, 404, { error: 'No such job' })
      if (req.method === 'GET' && parts.length === 2) return send(res, 200, job.status)
      if (req.method === 'GET' && parts[2] === 'result') {
        if (!job.result) return send(res, 409, { error: `The job is ${job.status.status}` })
        return send(res, 200, job.result)
      }
      if (req.method === 'POST' && parts[2] === 'cancel') return send(res, this.cancel(id) ? 200 : 409, job.status)
      return send(res, 404, { error: 'Not found' })
    } catch (err) {
      send(res, 400, { error: err instanceof Error ? err.message : String(err) })
    }
  }

  listen(port: number, host = '0.0.0.0'): Promise<http.Server> {
    const server = http.createServer((req, res) => void this.handle(req, res))
    return new Promise((resolve) => server.listen(port, host, () => resolve(server)))
  }
}
