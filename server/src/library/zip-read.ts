import { closeSync, createReadStream, createWriteStream, fstatSync, openSync, readSync } from 'node:fs'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib'

/** A zip opened for picking out single entries. */
export interface ZipPeek {
  names: string[]
  /** The entry's bytes, or null when it isn't there, is too big or can't be unpacked. */
  read(name: string): Buffer | null
}

export interface ZipEntry {
  method: number
  packed: number
  size: number
  offset: number
  crc: number
  encrypted: boolean
}

/** The list of files alone is read whole; a zip with more than this is not a book. */
const MAX_DIRECTORY = 32 * 1024 * 1024
/** Details files are a few KB. Anything far past that is not what was asked for. */
const MAX_ENTRY = 8 * 1024 * 1024

const bytesAt = (fd: number, length: number, position: number) => {
  const buf = Buffer.alloc(length)
  return readSync(fd, buf, 0, length, position) === length ? buf : null
}

/** Names are UTF-8 in most zips. Older tools wrote them in a single-byte alphabet, which UTF-8 refuses. */
function nameOf(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return bytes.toString('latin1')
  }
}

/** Every file a zip lists, by name, or null when it isn't a readable zip. */
function directory(fd: number): Map<string, ZipEntry> | null {
  const total = fstatSync(fd).size
  const at = (length: number, position: number) => bytesAt(fd, length, position)
  // The end record sits after the list of files, followed only by an optional comment.
  const tailSize = Math.min(total, 65_557)
  const tail = at(tailSize, total - tailSize)
  if (!tail) return null
  let end = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) return null
  let dirSize = tail.readUInt32LE(end + 12)
  let dirOffset = tail.readUInt32LE(end + 16)
  if (dirOffset === 0xffffffff || dirSize === 0xffffffff || tail.readUInt16LE(end + 10) === 0xffff) {
    // Past 4 GB or 65,535 files the real numbers are in the zip64 record the locator points at.
    const locator = end >= 20 && tail.readUInt32LE(end - 20) === 0x07064b50 ? tail.subarray(end - 20, end) : null
    const record = locator ? at(56, Number(locator.readBigUInt64LE(8))) : null
    if (!record || record.readUInt32LE(0) !== 0x06064b50) return null
    dirSize = Number(record.readBigUInt64LE(40))
    dirOffset = Number(record.readBigUInt64LE(48))
  }
  if (dirSize > MAX_DIRECTORY || dirOffset + dirSize > total) return null
  const dir = at(dirSize, dirOffset)
  if (!dir) return null
  const entries = new Map<string, ZipEntry>()
  for (let p = 0; p + 46 <= dir.length && dir.readUInt32LE(p) === 0x02014b50; ) {
    const nameLength = dir.readUInt16LE(p + 28)
    const extraLength = dir.readUInt16LE(p + 30)
    const entry: ZipEntry = { method: dir.readUInt16LE(p + 10), packed: dir.readUInt32LE(p + 20), size: dir.readUInt32LE(p + 24), offset: dir.readUInt32LE(p + 42), crc: dir.readUInt32LE(p + 16), encrypted: (dir.readUInt16LE(p + 8) & 1) === 1 }
    const name = nameOf(dir.subarray(p + 46, p + 46 + nameLength))
    // Zip64 sizes: only the fields that overflowed are present, in this order.
    const extraEnd = p + 46 + nameLength + extraLength
    for (let x = p + 46 + nameLength; x + 4 <= extraEnd; ) {
      const id = dir.readUInt16LE(x)
      const length = dir.readUInt16LE(x + 2)
      if (id === 1) {
        let v = x + 4
        const next = () => {
          const n = v + 8 <= extraEnd ? Number(dir.readBigUInt64LE(v)) : 0
          v += 8
          return n
        }
        if (entry.size === 0xffffffff) entry.size = next()
        if (entry.packed === 0xffffffff) entry.packed = next()
        if (entry.offset === 0xffffffff) entry.offset = next()
      }
      x += 4 + length
    }
    if (!entries.has(name)) entries.set(name, entry)
    p = extraEnd + dir.readUInt16LE(p + 32)
  }
  return entries
}

/**
 * Reads chosen entries of a zip without loading the rest: the list of files at its end, then only
 * the bytes asked for. A scan opens every EPUB and CBZ once, and comic archives run to hundreds
 * of megabytes. Returns null when the file isn't a readable zip.
 */
export function peekZip<T>(file: string, use: (zip: ZipPeek) => T): T | null {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch {
    return null
  }
  try {
    const entries = directory(fd)
    if (!entries) return null
    const at = (length: number, position: number) => bytesAt(fd, length, position)
    return use({
      names: [...entries.keys()],
      read(name) {
        const e = entries.get(name)
        if (!e || e.size > MAX_ENTRY || e.packed > MAX_ENTRY || (e.method !== 0 && e.method !== 8)) return null
        const header = at(30, e.offset)
        if (!header || header.readUInt32LE(0) !== 0x04034b50) return null
        const data = at(e.packed, e.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28))
        if (!data) return null
        try {
          return e.method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_ENTRY })
        } catch {
          return null
        }
      }
    })
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

/** What a zip holds, without unpacking it; null when it isn't a readable zip. */
export function listZip(file: string): Map<string, ZipEntry> | null {
  const fd = openSync(file, 'r')
  try {
    return directory(fd)
  } catch {
    // A list of files that breaks off.
    return null
  } finally {
    closeSync(fd)
  }
}

/**
 * Unpacks one entry to a file a piece at a time, so its size doesn't matter. Fails when what comes
 * out isn't what the zip says it holds: a different size, or different bytes.
 */
export async function unzipEntry(file: string, entry: ZipEntry, target: string): Promise<void> {
  const damaged = () => new Error('The archive is damaged')
  if (entry.encrypted) throw new Error('The archive needs a password')
  if (entry.method !== 0 && entry.method !== 8) throw new Error("The archive is packed in a way that can't be read")
  const fd = openSync(file, 'r')
  let header: Buffer | null
  try {
    header = bytesAt(fd, 30, entry.offset)
  } finally {
    closeSync(fd)
  }
  if (!header || header.readUInt32LE(0) !== 0x04034b50) throw damaged()
  const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
  let size = 0
  let crc = 0
  const checked = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length
      // Stops a file that says it is small and never ends.
      if (size > entry.size) return done(damaged())
      crc = crc32(chunk, crc)
      done(null, chunk)
    }
  })
  const out = createWriteStream(target, { flags: 'wx' })
  if (!entry.packed) {
    await pipeline([Buffer.alloc(0)], out)
  } else {
    const packed = createReadStream(file, { start, end: start + entry.packed - 1 })
    try {
      await (entry.method === 0 ? pipeline(packed, checked, out) : pipeline(packed, createInflateRaw(), checked, out))
    } catch (err) {
      throw (err as NodeJS.ErrnoException).code?.startsWith('Z_') ? damaged() : err
    }
  }
  if (size !== entry.size || crc !== entry.crc) throw damaged()
}
