/**
 * Repacks a RAR, 7z or tar comic archive as a CBZ. Runs in a worker thread because the
 * decoder is synchronous WebAssembly and a large archive would otherwise stall the server.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { repackComic } from './repack.js'

const { source, target } = workerData as { source: string; target: string }

repackComic(source, target).then(
  (result) => parentPort?.postMessage({ ok: true, ...result }),
  (err: unknown) => parentPort?.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) })
)
