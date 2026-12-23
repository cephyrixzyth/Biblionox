import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { rename, rm, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'

/**
 * Talks to a Noctiflux server. Three parts of it are used:
 * - the desk's signed API, to list flows, queue a file and follow it;
 * - the FileDrop portal, to upload a file when the two servers don't share folders;
 * - the Forge compute service, for speech-to-text, language detection and loudness.
 */

export type FetchLike = typeof fetch

/** Noctiflux' file statuses, by the numbers runs are followed with. */
export const FILE_STATUS = { unprocessed: 0, processed: 1, processing: 2, failed: 4, onHold: -3, disabled: -2, outOfSchedule: -1 } as const
/** The names the signed API gives those statuses. */
const STATUS_BY_NAME: Record<string, number> = { queued: 0, done: 1, processing: 2, failed: 4, on_hold: -3, disabled: -2, out_of_schedule: -1 }
/** Blueprint kinds as flow types: only 0 (a process blueprint) can take a file. */
const TYPE_BY_KIND: Record<string, number> = { process: 0, failure: 1, module: 2, drop: 3 }

export interface FlowSummary {
  uid: string
  name: string
  type: number
  description: string | null
  enabled?: boolean
}

export interface FileRecord {
  uid: string
  status: number
  name: string
  outputPath: string | null
  failureReason: string | null
  originalSize: number
  finalSize: number
  flowName: string | null
}

export class NoctifluxError extends Error {
  constructor(
    message: string,
    readonly status = 0
  ) {
    super(message)
    this.name = 'NoctifluxError'
  }
}

/**
 * The signature Noctiflux checks: HMAC-SHA256 with the API token over
 * "METHOD:path:timestamp:nonce:sha256(body)", where the path has no query string and an empty
 * body hashes to an empty string.
 */
export function signRequest(token: string, method: string, path: string, body: Buffer | null, now = Math.floor(Date.now() / 1000), nonce = randomBytes(16).toString('hex')) {
  const hashed = body && body.length ? createHash('sha256').update(body).digest('hex') : ''
  const signature = createHmac('sha256', token).update([method.toUpperCase(), decodeURIComponent(path.split('?')[0]), String(now), nonce, hashed].join(':')).digest('hex')
  return { 'X-Timestamp': String(now), 'X-Nonce': nonce, 'X-Signature': signature }
}

async function errorText(res: Response) {
  const text = (await res.text().catch(() => '')).slice(0, 500)
  try {
    const parsed = JSON.parse(text) as { error?: string }
    if (parsed.error) return parsed.error
  } catch {
    /* plain text */
  }
  return text.trim()
}

/** Streams a response body into a file, through a temporary name so a broken download leaves nothing behind. */
async function saveBody(res: Response, destination: string) {
  if (!res.body) throw new NoctifluxError('Noctiflux sent an empty file')
  const partial = `${destination}.partial`
  try {
    await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream), createWriteStream(partial))
    await rename(partial, destination)
  } catch (err) {
    await rm(partial, { force: true })
    throw err
  }
  return (await stat(destination)).size
}

/** The file name a download carries in its Content-Disposition header, or null. */
export function downloadName(res: Response): string | null {
  const header = res.headers.get('content-disposition') ?? ''
  const encoded = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)
  let name = /filename\s*=\s*"?([^";]+)"?/.exec(header)?.[1] ?? null
  if (encoded) {
    try {
      name = decodeURIComponent(encoded[1].trim())
    } catch {
      /* keep the plain name */
    }
  }
  // Only the last part counts, so a name can never point outside the folder it is saved in.
  const base = name?.replace(/\\/g, '/').split('/').pop()?.trim()
  return base && base !== '.' && base !== '..' ? base : null
}

function fileBody(path: string) {
  return Readable.toWeb(createReadStream(path)) as unknown as ReadableStream
}

/** Time allowed for a whole upload or download; questions get a minute. */
const DOWNLOAD_MS = 2 * 60 * 60_000
const QUESTION_MS = 60_000

export class NoctifluxClient {
  constructor(
    readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: FetchLike = (...a) => fetch(...a)
  ) {}

  private async request(method: string, path: string, body?: unknown, timeoutMs = 60_000): Promise<Response> {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body))
    const headers: Record<string, string> = { ...signRequest(this.token, method, path, data) }
    if (data) headers['Content-Type'] = 'application/json'
    let res: Response
    try {
      res = await this.fetchImpl(new URL(path, this.baseUrl), { method, headers, body: data ?? undefined, signal: AbortSignal.timeout(timeoutMs) })
    } catch (err) {
      throw new NoctifluxError(`Can't reach Noctiflux at ${this.baseUrl}: ${(err as Error).message}`)
    }
    if (res.status === 401) throw new NoctifluxError(`Noctiflux refused the API token (${await errorText(res)})`, 401)
    // The desk only answers on the addresses it was told about; anything else gets a bare 403 page.
    if (res.status === 403 && !(res.headers.get('content-type') ?? '').includes('json'))
      throw new NoctifluxError(`Noctiflux doesn't answer on ${new URL(this.baseUrl).host}. Add ${new URL(this.baseUrl).origin} to NOCTIFLUX_DESK_ORIGINS on the Noctiflux server`, 403)
    if (res.status === 404 && path === '/api/status') throw new NoctifluxError("Noctiflux' API is turned off; enable it under API settings", 404)
    if (!res.ok) throw new NoctifluxError(`Noctiflux: ${method} ${path.split('?')[0]} failed (${res.status}) ${await errorText(res)}`.trim(), res.status)
    return res
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const res = await this.request(method, path, body)
    if (res.status === 204) return null
    const text = await res.text()
    return text ? (JSON.parse(text) as T) : null
  }

  /** The queue counts; used as the connection test. */
  async status(): Promise<Record<string, unknown>> {
    return (await this.json<Record<string, unknown>>('GET', '/api/status')) ?? {}
  }

  /** Every saved blueprint. Noctiflux calls its flows blueprints; a "process" one takes a file. */
  async flows(): Promise<FlowSummary[]> {
    const list = (await this.json<Record<string, unknown>[]>('GET', '/api/blueprints')) ?? []
    return list.map((f) => ({
      uid: String(f.id).toLowerCase(),
      name: String(f.name ?? ''),
      type: TYPE_BY_KIND[String(f.kind ?? 'process')] ?? 9,
      description: (typeof f.summary === 'string' && f.summary) || null,
      enabled: typeof f.enabled === 'boolean' ? f.enabled : undefined
    }))
  }

  /** Saves a new blueprint and returns it as stored, with the id Noctiflux gave it. */
  async importFlow(flow: Record<string, unknown>) {
    return this.json<Record<string, unknown>>('POST', '/api/blueprints/import', flow)
  }

  async deleteFlows(uids: string[]) {
    await this.request('POST', '/api/blueprints/delete', { ids: uids })
  }

  async setFlowEnabled(uid: string, enabled: boolean) {
    await this.request('POST', `/api/blueprints/${encodeURIComponent(uid)}/${enabled ? 'enable' : 'disable'}`, {})
  }

  /** Queues a server-side path with a blueprint. Noctiflux answers with nothing; find the record with findByPath. */
  async manuallyAdd(path: string, flowUid: string, variables: Record<string, string> = {}) {
    await this.request('POST', '/api/files', { paths: [path], blueprint: flowUid, variables })
  }

  /** The newest file record for a path, or null while Noctiflux hasn't recorded it yet. */
  async findByPath(path: string): Promise<string | null> {
    const rows = (await this.json<Record<string, unknown>[]>('POST', '/api/files/search', { path, limit: 20 })) ?? []
    // The search matches part of the path; only the exact one will do. The list is newest first.
    const want = path.replace(/\\/g, '/')
    const exact = rows.find((r) => String(r.path ?? '').replace(/\\/g, '/') === want)
    return exact?.id ? String(exact.id) : null
  }

  async file(uid: string): Promise<FileRecord | null> {
    let f: Record<string, unknown> | null
    try {
      f = await this.json<Record<string, unknown>>('GET', `/api/files/${encodeURIComponent(uid)}`)
    } catch (err) {
      if (err instanceof NoctifluxError && err.status === 404) return null
      throw err
    }
    if (!f) return null
    const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
    return {
      uid: String(f.id ?? uid),
      status: STATUS_BY_NAME[String(f.status)] ?? FILE_STATUS.unprocessed,
      name: String(f.path ?? ''),
      outputPath: text(f.output_path),
      failureReason: text(f.failure),
      originalSize: Number(f.original_bytes ?? 0),
      finalSize: Number(f.final_bytes ?? 0),
      flowName: text((f.blueprint as { name?: unknown } | null)?.name)
    }
  }

  /** Saves the finished file into destination; returns its size and the name Noctiflux gives it. */
  async download(uid: string, destination: string) {
    // The time limit covers the whole file, so a download gets far longer than a question does.
    const res = await this.request('GET', `/api/files/${encodeURIComponent(uid)}/download`, undefined, DOWNLOAD_MS)
    const name = downloadName(res)
    return { size: await saveBody(res, destination), name }
  }

  /** Asks Noctiflux to stop a queued or running file. */
  async abort(uid: string) {
    await this.request('POST', '/api/files/cancel', { ids: [uid] }).catch(() => undefined)
  }
}

/**
 * The FileDrop portal's plain upload, for a Noctiflux that can't see Biblionox's folders. Only a
 * portal that doesn't require sign-in can be used, and each flow must be published there.
 */
export class FileDropClient {
  constructor(
    readonly baseUrl: string,
    private readonly fetchImpl: FetchLike = (...a) => fetch(...a)
  ) {}

  private async call(path: string, init: RequestInit) {
    let res: Response
    try {
      res = await this.fetchImpl(new URL(path, this.baseUrl), init)
    } catch (err) {
      throw new NoctifluxError(`Can't reach the FileDrop portal at ${this.baseUrl}: ${(err as Error).message}`)
    }
    if (res.status === 401) throw new NoctifluxError('The FileDrop portal requires sign-in; turn that off or use shared folders', 401)
    return res
  }

  /** Uploads a file to a published flow (its number in FileDrop) and returns the private receipt. */
  async submit(path: string, name: string, flowNumber: number, fields: Record<string, unknown> = {}): Promise<string> {
    const size = (await stat(path)).size
    const res = await this.call('/submit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(size),
        'X-Filename': encodeURIComponent(name),
        'X-Flow': String(flowNumber),
        ...(Object.keys(fields).length ? { 'X-Fields': encodeURIComponent(JSON.stringify(fields)) } : {})
      },
      body: fileBody(path),
      duplex: 'half',
      signal: AbortSignal.timeout(DOWNLOAD_MS)
    } as RequestInit)
    if (res.status === 404) throw new NoctifluxError(`FileDrop has no published flow number ${flowNumber}`, 404)
    if (!res.ok) throw new NoctifluxError(`FileDrop refused the upload (${res.status}) ${await errorText(res)}`.trim(), res.status)
    const body = (await res.json()) as { token?: string }
    if (!body.token) throw new NoctifluxError('FileDrop sent no receipt')
    return body.token
  }

  private form(token: string, timeoutMs = QUESTION_MS) {
    return { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `token=${encodeURIComponent(token)}`, signal: AbortSignal.timeout(timeoutMs) }
  }

  async status(token: string): Promise<{ status: string; result: string | null }> {
    const res = await this.call('/status', this.form(token))
    if (!res.ok) throw new NoctifluxError(`FileDrop couldn't find this upload (${res.status})`, res.status)
    const body = (await res.json()) as { status?: string; result?: string | null }
    return { status: String(body.status ?? ''), result: body.result ?? null }
  }

  async download(token: string, destination: string) {
    const res = await this.call('/download', this.form(token, DOWNLOAD_MS))
    if (!res.ok) throw new NoctifluxError(`FileDrop has no result to download (${res.status})`, res.status)
    return saveBody(res, destination)
  }
}

/** Forge task names, by what Biblionox uses them for. */
export const FORGE_TASKS = { transcript: 'GenerateSubtitles', language: 'DetectLanguage', loudness: 'AudioNormalization' } as const

export interface ForgeTaskState {
  status: string
  result: Record<string, unknown> | null
  error: string | null
  progress: number | null
}

/** Noctiflux' Forge compute service (speech-to-text, language detection, loudness). */
export class ForgeClient {
  constructor(
    readonly baseUrl: string,
    private readonly key: string,
    private readonly fetchImpl: FetchLike = (...a) => fetch(...a)
  ) {}

  private headers(extra: Record<string, string> = {}) {
    return { 'x-api-key': this.key, 'x-agent-name': 'Biblionox', ...extra }
  }

  private async call(method: string, path: string, init: RequestInit = {}) {
    let res: Response
    try {
      res = await this.fetchImpl(new URL(path, this.baseUrl), { method, signal: AbortSignal.timeout(init.body instanceof ReadableStream ? DOWNLOAD_MS : QUESTION_MS), ...init })
    } catch (err) {
      throw new NoctifluxError(`Can't reach Forge at ${this.baseUrl}: ${(err as Error).message}`)
    }
    if (res.status === 401 || res.status === 403) throw new NoctifluxError('Forge refused the worker key', res.status)
    if (res.status === 507) throw new NoctifluxError("Forge's upload storage is full", 507)
    if (res.status === 413) throw new NoctifluxError("The file is larger than Forge's upload limit", 413)
    if (!res.ok) throw new NoctifluxError(`Forge: ${method} ${path.split('?')[0]} failed (${res.status}) ${await errorText(res)}`.trim(), res.status)
    return res
  }

  async health(): Promise<Record<string, unknown>> {
    const res = await this.call('GET', '/v1/health', { headers: { Authorization: `Bearer ${this.key}` } })
    return (await res.json().catch(() => ({}))) as Record<string, unknown>
  }

  /** Uploads a file Forge keeps for an hour by default; returns its id. */
  async upload(path: string, name: string, expirySec = 6 * 3600): Promise<string> {
    const size = (await stat(path)).size
    const res = await this.call('POST', '/remote/upload?format=noctiflux', {
      headers: this.headers({
        'x-file-name': name.replace(/[^\x20-\x7e]/g, '_'),
        'x-file-expiry': String(expirySec),
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(size)
      }),
      body: fileBody(path),
      duplex: 'half'
    } as RequestInit)
    const body = (await res.json()) as { id?: string }
    if (!body.id) throw new NoctifluxError('Forge sent no upload id')
    return body.id
  }

  async submit(task: string, payload: Record<string, unknown>, label: string): Promise<string> {
    const res = await this.call('POST', `/remote/task/${task}?displayName=${encodeURIComponent(label.slice(0, 200))}&format=noctiflux`, {
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload)
    })
    const body = (await res.json()) as { id?: string }
    if (!body.id) throw new NoctifluxError('Forge sent no task id')
    return body.id
  }

  async task(id: string): Promise<ForgeTaskState> {
    const res = await this.call('GET', `/remote/task/${encodeURIComponent(id)}?format=noctiflux`, { headers: this.headers() })
    const body = (await res.json()) as Record<string, unknown>
    let result = body.result as unknown
    if (typeof result === 'string') {
      try {
        result = JSON.parse(result)
      } catch {
        result = { text: result }
      }
    }
    const progress = Number(body.progress)
    return {
      status: String(body.status ?? '').toLowerCase(),
      result: result && typeof result === 'object' ? Object.fromEntries(Object.entries(result as object).map(([k, v]) => [k.toLowerCase(), v])) : null,
      error: typeof body.error === 'string' && body.error ? body.error : null,
      progress: Number.isFinite(progress) ? (progress > 1 ? progress / 100 : progress) : null
    }
  }

  async cancel(id: string) {
    await this.call('POST', `/remote/task/${encodeURIComponent(id)}/cancel`, { headers: this.headers() }).catch(() => undefined)
  }
}

/** Forge's task states: 2 (or "complete") is done; 0 and 1 are waiting or running. */
export const forgeDone = (s: string) => ['2', 'complete', 'completed', 'success', 'succeeded'].includes(s)
export const forgeBusy = (s: string) => ['0', '1', 'queued', 'running', 'processing', 'pending'].includes(s)
