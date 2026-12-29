import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { compiled } from '../plugins/compiled.js'

/**
 * Runs a heavy, self-contained function (unpacking a whole EPUB or comic, repacking one) on a
 * second thread, so the server keeps answering while it works. The function is named by its
 * module under src/ and its export; arguments and the result are copied across, so they must
 * be plain data (strings, numbers, byte arrays, plain objects).
 *
 * One helper thread is kept and reused; it takes one piece of work at a time, which also
 * bounds memory: each piece holds a whole file.
 */

const here = path.dirname(fileURLToPath(import.meta.url))
const WORKER = compiled(here, 'offload-worker')

interface Waiting {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
}

let worker: Worker | null = null
let nextId = 1
const waiting = new Map<number, Waiting>()

function failAll(w: Worker, message: string) {
  if (worker !== w) return
  worker = null
  for (const p of waiting.values()) p.reject(new Error(message))
  waiting.clear()
}

function helper(): Worker {
  if (worker) return worker
  const w = new Worker(WORKER)
  // The helper never keeps the server (or a test run) alive by itself.
  w.unref()
  w.on('message', (msg: { id: number; ok: boolean; result?: unknown; error?: string }) => {
    const p = waiting.get(msg.id)
    if (!p) return
    waiting.delete(msg.id)
    if (msg.ok) p.resolve(msg.result)
    else p.reject(new Error(msg.error))
  })
  w.on('error', (err) => failAll(w, `The file helper stopped: ${err.message}`))
  w.on('exit', () => failAll(w, 'The file helper stopped'))
  worker = w
  return w
}

/** `module` is a path under src/ without its extension, such as "sync/kepub". */
export async function offload<T>(module: string, fn: string, args: unknown[]): Promise<T> {
  // Without a compiled helper (sources run directly and never built) the work is done in place.
  if (!existsSync(WORKER)) {
    const mod = (await import(pathToFileURL(path.join(here, '..', `${module}.js`)).href)) as Record<string, (...a: unknown[]) => unknown>
    return (await mod[fn](...args)) as T
  }
  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject })
    helper().postMessage({ id, module, fn, args })
  })
}

/**
 * The same, on a thread of its own that ends with the work: for a job that takes minutes, which
 * would keep covers and scans waiting behind it. Aborting stops it at once.
 */
export async function offloadAlone<T>(module: string, fn: string, args: unknown[], signal?: AbortSignal): Promise<T> {
  if (!existsSync(WORKER)) return offload<T>(module, fn, args)
  if (signal?.aborted) throw new Error('Stopped')
  const w = new Worker(WORKER)
  const stop = () => void w.terminate()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    return await new Promise<T>((resolve, reject) => {
      w.on('message', (msg: { ok: boolean; result?: unknown; error?: string }) => (msg.ok ? resolve(msg.result as T) : reject(new Error(msg.error))))
      w.on('error', (err) => reject(new Error(`The file helper stopped: ${err.message}`)))
      w.on('exit', () => reject(new Error(signal?.aborted ? 'Stopped' : 'The file helper stopped')))
      w.postMessage({ id: 0, module, fn, args })
    })
  } finally {
    signal?.removeEventListener('abort', stop)
    await w.terminate()
  }
}

/** Stops the helper thread (shutdown and tests). */
export async function stopOffload() {
  const w = worker
  if (w) await w.terminate()
}
