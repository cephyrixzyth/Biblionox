import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { offload } from '../jobs/offload.js'
import { DOCUMENT_EXT, extensionOf } from '../library/media-types.js'

/** Changed when the books come out differently, so ones made before are made again. */
const VERSION = 1
/** The books made from documents take at most this much room; those read longest ago go first. */
const LIMIT = 512 * 1024 * 1024

export const isDocument = (file: string) => DOCUMENT_EXT.includes(extensionOf(file))
const cacheDir = () => path.join(process.env.CACHE_DIR ?? path.join(os.tmpdir(), 'biblionox-cache'), 'documents')

function prune(dir: string, keep: string) {
  const files = readdirSync(dir)
    .filter((n) => n.endsWith('.epub') && path.join(dir, n) !== keep)
    .map((n) => ({ p: path.join(dir, n), s: statSync(path.join(dir, n)) }))
    .sort((a, b) => b.s.mtimeMs - a.s.mtimeMs)
  let total = statSync(keep).size
  for (const f of files) {
    total += f.s.size
    if (total > LIMIT) rmSync(f.p, { force: true })
  }
}

const inFlight = new Map<string, Promise<string>>()

/** The path of the EPUB made from a document, made on first use and again when the document changes. */
export async function readableEpub(source: string): Promise<string> {
  const s = statSync(source)
  const key = createHash('sha256').update(`${VERSION}\0${path.resolve(source)}\0${s.size}\0${s.mtimeMs}`).digest('hex').slice(0, 32)
  const dir = cacheDir()
  const target = path.join(dir, `${key}.epub`)
  if (existsSync(target)) {
    utimesSync(target, new Date(), new Date())
    return target
  }
  let job = inFlight.get(key)
  if (!job) {
    job = (async () => {
      mkdirSync(dir, { recursive: true })
      await offload<void>('documents/epub', 'writeDocumentEpub', [source, target])
      prune(dir, target)
      return target
    })().finally(() => inFlight.delete(key))
    inFlight.set(key, job)
  }
  return job
}
