import { closeSync, openSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import { inflateSync } from 'fflate'
import { needsConversion, readableCbz } from './archive.js'

/**
 * Single pages out of a comic archive, for readers and apps that stream a comic a page at a time
 * instead of downloading it. Only the zip's table of contents and the one page asked
 * for are read, so a 500 MB comic costs no more than a small one.
 */

interface Entry {
  name: string
  method: number
  compressed: number
  size: number
  offset: number
}

const IMAGE = /\.(jpe?g|png|webp|gif|avif|bmp)$/i
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp' }

function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length)
  let done = 0
  while (done < length) {
    const n = readSync(fd, buf, done, length - done, position + done)
    if (!n) break
    done += n
  }
  return buf.subarray(0, done)
}

/** The zip's entries, from its central directory. */
function entries(fd: number, fileSize: number): Entry[] {
  const tail = readAt(fd, Math.max(0, fileSize - 65_557), Math.min(fileSize, 65_557))
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('Not a zip archive')
  const count = tail.readUInt16LE(eocd + 10)
  const dirSize = tail.readUInt32LE(eocd + 12)
  const dirOffset = tail.readUInt32LE(eocd + 16)
  if (dirOffset === 0xffffffff || count === 0xffff) throw new Error('Zip64 archives are not supported for page streaming')
  const dir = readAt(fd, dirOffset, dirSize)
  const out: Entry[] = []
  let at = 0
  for (let i = 0; i < count && at + 46 <= dir.length; i++) {
    if (dir.readUInt32LE(at) !== 0x02014b50) break
    const method = dir.readUInt16LE(at + 10)
    const compressed = dir.readUInt32LE(at + 20)
    const size = dir.readUInt32LE(at + 24)
    const nameLen = dir.readUInt16LE(at + 28)
    const extraLen = dir.readUInt16LE(at + 30)
    const commentLen = dir.readUInt16LE(at + 32)
    const offset = dir.readUInt32LE(at + 42)
    const name = dir.subarray(at + 46, at + 46 + nameLen).toString('utf8')
    out.push({ name, method, compressed, size, offset })
    at += 46 + nameLen + extraLen + commentLen
  }
  return out
}

const isPage = (name: string) => IMAGE.test(name) && !name.split('/').some((p) => p.startsWith('.') || p === '__MACOSX')

// Tables of contents of recently read comics, by path, size and change time.
const tocs = new Map<string, Entry[]>()

async function pageList(source: string): Promise<{ file: string; pages: Entry[] }> {
  const file = needsConversion(source) ? await readableCbz(source) : source
  const st = statSync(file)
  const key = `${file}\0${st.size}\0${st.mtimeMs}`
  let pages = tocs.get(key)
  if (!pages) {
    const fd = openSync(file, 'r')
    try {
      pages = entries(fd, st.size)
        .filter((e) => isPage(e.name))
        .sort((a, b) => natural.compare(a.name, b.name))
    } finally {
      closeSync(fd)
    }
    tocs.set(key, pages)
    if (tocs.size > 200) tocs.delete(tocs.keys().next().value!)
  }
  return { file, pages }
}

/** How many pages a comic has. */
export async function comicPageCount(source: string): Promise<number> {
  return (await pageList(source)).pages.length
}

/** One page, counted from 0, with its type. */
export async function comicPage(source: string, index: number): Promise<{ data: Uint8Array; mime: string } | null> {
  const { file, pages } = await pageList(source)
  const entry = pages[index]
  if (!entry) return null
  // The size is the archive's own claim, and memory is set aside for it before unpacking.
  if (entry.size > 200 * 1024 * 1024) throw new Error(`${entry.name} is too large for a page`)
  const fd = openSync(file, 'r')
  try {
    const local = readAt(fd, entry.offset, 30)
    if (local.readUInt32LE(0) !== 0x04034b50) throw new Error('Damaged zip entry')
    const start = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
    const raw = readAt(fd, start, entry.compressed)
    const data = entry.method === 0 ? raw : entry.method === 8 ? inflateSync(raw, { out: new Uint8Array(entry.size) }) : null
    if (!data) throw new Error(`Unsupported compression in ${entry.name}`)
    return { data, mime: MIME[path.extname(entry.name).slice(1).toLowerCase()] ?? 'application/octet-stream' }
  } finally {
    closeSync(fd)
  }
}
