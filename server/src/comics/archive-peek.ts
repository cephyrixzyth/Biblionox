import { readFileSync, statSync } from 'node:fs'
import { ArchiveReader, libarchiveWasm } from 'libarchive-wasm'
import { keepEntry } from './archive-entries.js'

/** The archive is held in memory while it is read. */
const MAX_BYTES = 400 * 1024 * 1024

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Goes through a RAR, 7z or tar archive, unpacking the first file `wanted` says yes to. */
async function unpackOne(data: Int8Array, wanted: (name: string) => boolean): Promise<Uint8Array | null> {
  const reader = new ArchiveReader(await libarchiveWasm(), data)
  try {
    for (const entry of reader.entries()) {
      if (entry.getFiletype() !== 'File' || !wanted(entry.getPathname())) continue
      const bytes = entry.readData()
      return bytes ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice() : null
    }
    return null
  } finally {
    reader.free()
  }
}

function load(file: string): Int8Array | null {
  if (statSync(file).size > MAX_BYTES) return null
  const data = readFileSync(file)
  return new Int8Array(data.buffer, data.byteOffset, data.byteLength)
}

/** The ComicInfo.xml of a CBR, CB7 or CBT, or null when it has none. Run it on the helper thread (see offload). */
export async function archiveComicInfo(file: string): Promise<string | null> {
  const data = load(file)
  const xml = data && (await unpackOne(data, (name) => keepEntry(name)?.kind === 'info'))
  return xml ? Buffer.from(xml).toString('utf8') : null
}

/** For offload(): the first page of a CBR, CB7 or CBT, in reading order. */
export async function archiveFirstPageOf(file: string): Promise<{ data: Uint8Array; ext: string } | null> {
  const data = load(file)
  if (!data) return null
  const pages: string[] = []
  await unpackOne(data, (name) => {
    if (keepEntry(name)?.kind === 'page' && /\.(jpe?g|png|webp)$/i.test(name)) pages.push(name)
    return false
  })
  const first = pages.sort(natural.compare)[0]
  const page = first === undefined ? null : await unpackOne(data, (name) => name === first)
  return page ? { data: page, ext: first.split('.').pop()!.toLowerCase().replace('jpeg', 'jpg') } : null
}
