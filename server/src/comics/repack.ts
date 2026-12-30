import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { zipSync, type Zippable } from 'fflate'
import { ArchiveReader, libarchiveWasm } from 'libarchive-wasm'
import { keepEntry } from './archive-entries.js'

/**
 * The files of a RAR, 7z, tar or zip archive held in memory, one after the other. `whole` refuses
 * an archive that breaks off or is damaged. Without it, what could be read before that is all there is.
 */
export async function* archiveFiles(data: Uint8Array, whole: boolean): AsyncGenerator<{ name: string; size: number; read(): Uint8Array }> {
  const lib = await libarchiveWasm()
  const reader = new ArchiveReader(lib, new Int8Array(data.buffer, data.byteOffset, data.byteLength))
  try {
    for (const entry of reader.entries()) {
      if (entry.getFiletype() !== 'File') continue
      if (whole && entry.isEncrypted()) throw new Error('The archive needs a password')
      const size = entry.getSize()
      yield {
        name: entry.getPathname(),
        size,
        read() {
          const bytes = entry.readData()
          if (whole && (bytes?.length ?? 0) !== size) throw new Error('The archive is damaged')
          return bytes ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice() : new Uint8Array()
        }
      }
    }
    // The end of the archive and an error in its middle look the same to the loop above.
    const problem = lib.error_string(reader.archive)
    if (whole && problem) throw new Error('The archive is damaged')
  } finally {
    reader.free()
  }
}

/** Repacks a comic archive as a CBZ. Heavy, so it belongs on a thread of its own. */
export async function repackComic(source: string, target: string, whole = false): Promise<{ pages: number }> {
  const out: Zippable = {}
  let pages = 0
  for await (const file of archiveFiles(readFileSync(source), whole)) {
    const kept = keepEntry(file.name)
    if (!kept || kept.name in out || !file.size) continue
    // Pages are already compressed images, so they're stored as they are.
    out[kept.name] = [file.read(), { level: kept.kind === 'page' ? 0 : 6 }]
    if (kept.kind === 'page') pages++
  }
  if (!pages) throw new Error('The archive has no page images')
  // Written beside the target and moved into place, so a reader never sees half a file.
  const temp = `${target}.${process.pid}.part`
  writeFileSync(temp, zipSync(out))
  renameSync(temp, target)
  return { pages }
}
