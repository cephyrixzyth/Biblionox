/**
 * Comic archives the readers can't open directly (CBR, CB7, CBT) are repacked as CBZ on first
 * read and kept in the cache folder, so the web and phone readers only ever handle zip.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { offload } from '../jobs/offload.js'
import { compiled } from '../plugins/compiled.js'

const WORKER = compiled(path.dirname(fileURLToPath(import.meta.url)), 'archive-worker')

/** Extensions served as a converted CBZ. */
export const CONVERTIBLE = new Set(['cbr', 'cb7', 'cbt'])

export const needsConversion = (file: string) => CONVERTIBLE.has(path.extname(file).slice(1).toLowerCase())

export const cbzCacheDir = () => path.join(process.env.CACHE_DIR ?? path.join(os.tmpdir(), 'biblionox-cache'), 'comic-cbz')

/** Converted copies are trimmed, oldest read first, once the folder grows past this. */
const cacheLimitBytes = () => (Number(process.env.COMIC_CACHE_MB) > 0 ? Number(process.env.COMIC_CACHE_MB) : 2048) * 1024 * 1024

/** At most this many archives are decoded at once; each holds its whole archive in memory. */
const MAX_RUNNING = 2

const inFlight = new Map<string, Promise<string>>()
let running = 0
const waiting: (() => void)[] = []

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_RUNNING) await new Promise<void>((resolve) => waiting.push(resolve))
  running++
  try {
    return await fn()
  } finally {
    running--
    waiting.shift()?.()
  }
}

function convert(source: string, target: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, { workerData: { source, target } })
    let settled = false
    worker.once('message', (msg: { ok: boolean; pages?: number; error?: string }) => {
      settled = true
      if (msg.ok) resolve(msg.pages ?? 0)
      else reject(new Error(`The comic archive could not be read: ${msg.error}`))
    })
    worker.once('error', (err) => {
      settled = true
      reject(new Error(`The comic archive could not be read: ${err.message}`))
    })
    worker.once('exit', (code) => {
      if (!settled) reject(new Error(`The comic archive converter stopped (exit ${code})`))
    })
  })
}

/** Removes the least recently read conversions until the folder fits the limit again. */
export function pruneCbzCache(keep?: string, limit = cacheLimitBytes()): void {
  const dir = cbzCacheDir()
  if (!existsSync(dir)) return
  const files = readdirSync(dir)
    .filter((n) => n.endsWith('.cbz'))
    .map((n) => {
      const p = path.join(dir, n)
      const s = statSync(p)
      return { p, size: s.size, used: s.mtimeMs }
    })
    .sort((a, b) => a.used - b.used)
  let total = files.reduce((sum, f) => sum + f.size, 0)
  for (const f of files) {
    if (total <= limit) break
    if (f.p === keep) continue
    rmSync(f.p, { force: true })
    total -= f.size
  }
}

/**
 * Path of a CBZ with the same pages as `source`, converting it on first use. The copy is keyed
 * by the source's path, size and modification time, so a replaced file is converted afresh.
 */
export async function readableCbz(source: string): Promise<string> {
  const s = statSync(source)
  const key = createHash('sha256').update(`${path.resolve(source)}\0${s.size}\0${s.mtimeMs}`).digest('hex').slice(0, 32)
  const dir = cbzCacheDir()
  const target = path.join(dir, `${key}.cbz`)
  if (existsSync(target)) {
    const now = new Date()
    utimesSync(target, now, now) // marks it recently read for pruning
    return target
  }
  const pending = inFlight.get(key)
  if (pending) return pending
  const job = slot(async () => {
    mkdirSync(dir, { recursive: true })
    await convert(source, target)
    pruneCbzCache(target)
    return target
  }).finally(() => inFlight.delete(key))
  inFlight.set(key, job)
  return job
}

/** Number of pages in a CBR/CB7/CBT, or null when it can't be read. Converts it (into the cache) to count. */
export async function archivePageCount(source: string): Promise<number | null> {
  try {
    return await offload<number | null>('acquisition/media', 'cbzImageCount', [await readableCbz(source)])
  } catch {
    return null
  }
}
