/**
 * Repacks a RAR, 7z or tar comic archive as a CBZ. Runs in a worker thread because the
 * decoder is synchronous WebAssembly and a large archive would otherwise stall the server.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { zipSync, type Zippable } from 'fflate'
import { ArchiveReader, libarchiveWasm } from 'libarchive-wasm'
import { keepEntry } from './archive-entries.js'

interface Job {
  source: string
  target: string
}

async function run({ source, target }: Job): Promise<{ pages: number }> {
  const mod = await libarchiveWasm()
  const data = readFileSync(source)
  const reader = new ArchiveReader(mod, new Int8Array(data.buffer, data.byteOffset, data.byteLength))
  const out: Zippable = {}
  let pages = 0
  try {
    for (const entry of reader.entries()) {
      if (entry.getFiletype() !== 'File') continue
      const kept = keepEntry(entry.getPathname())
      if (!kept || kept.name in out) continue
      const bytes = entry.readData()
      if (!bytes) continue
      // Pages are already compressed images, so they're stored as they are.
      out[kept.name] = [new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice(), { level: kept.kind === 'page' ? 0 : 6 }]
      if (kept.kind === 'page') pages++
    }
  } finally {
    reader.free()
  }
  if (!pages) throw new Error('The archive has no page images')
  // Written beside the target and moved into place, so a reader never sees half a file.
  const temp = `${target}.${process.pid}.part`
  writeFileSync(temp, zipSync(out))
  renameSync(temp, target)
  return { pages }
}

run(workerData as Job).then(
  (result) => parentPort?.postMessage({ ok: true, ...result }),
  (err: unknown) => parentPort?.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) })
)
