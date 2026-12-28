import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'

// Plain tar, the part of it backups need: files with short names, nothing else. A zip would do as
// well, but its simple form stops at 4 GB, and a big library's database passes that.

const BLOCK = 512

export interface TarSource {
  name: string
  /** What goes in: a file on disk, or the bytes themselves. */
  from: string | Buffer
}

function header(name: string, size: number, mtime: Date): Buffer {
  const b = Buffer.alloc(BLOCK)
  if (Buffer.byteLength(name) > 99) throw new Error(`The name ${name} is too long for the archive`)
  b.write(name, 0, 'utf8')
  b.write('0000600\0', 100)
  b.write('0000000\0', 108)
  b.write('0000000\0', 116)
  if (size < 8 ** 11) b.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
  else {
    // Past 8 GB the size is written as a plain number, marked by the top bit.
    b.writeBigUInt64BE(BigInt(size), 128)
    b[124] = 0x80
  }
  b.write(`${Math.floor(mtime.getTime() / 1000).toString(8).padStart(11, '0')}\0`, 136)
  b.write('0', 156)
  b.write('ustar\0' + '00', 257)
  b.fill(0x20, 148, 156)
  b.write(`${b.reduce((sum, x) => sum + x, 0).toString(8).padStart(6, '0')}\0 `, 148)
  return b
}

/** The bytes of a tar holding these files, read as they are written out. */
export async function* writeTar(sources: Iterable<TarSource>): AsyncGenerator<Buffer> {
  for (const { name, from } of sources) {
    const st = typeof from === 'string' ? await stat(from) : null
    const size = st ? st.size : from.length
    yield header(name, size, st?.mtime ?? new Date())
    let sent = 0
    if (typeof from !== 'string') {
      yield from
      sent = from.length
    } else if (size) {
      // Only as much as the header said, should the file be growing.
      for await (const chunk of createReadStream(from, { end: size - 1 })) {
        sent += (chunk as Buffer).length
        yield chunk as Buffer
      }
    }
    if (sent !== size) throw new Error(`${name} changed while it was being read`)
    if (size % BLOCK) yield Buffer.alloc(BLOCK - (size % BLOCK))
  }
  yield Buffer.alloc(BLOCK * 2)
}

export interface TarEntry {
  name: string
  size: number
  /** False for folders, links and anything else that isn't a plain file. */
  file: boolean
}

/**
 * Reads a tar piece by piece. `open` is asked about each entry before its bytes come, and gives
 * back what to do with them, or null to skip them; nothing is ever written by this function.
 */
export async function readTar(stream: AsyncIterable<Buffer>, open: (entry: TarEntry) => Promise<((chunk: Buffer) => Promise<void> | void) | null>): Promise<void> {
  const source = stream[Symbol.asyncIterator]()
  let held: Buffer = Buffer.alloc(0)
  /** Hands on exactly n bytes, in whatever pieces they come. */
  const take = async (n: number, to: (chunk: Buffer) => Promise<void> | void) => {
    let left = n
    while (left > 0) {
      if (!held.length) {
        const next = await source.next()
        if (next.done) throw new Error('The archive ends too early')
        held = next.value
        continue
      }
      const part = held.subarray(0, left)
      held = held.subarray(part.length)
      left -= part.length
      await to(part)
    }
  }
  for (;;) {
    const parts: Buffer[] = []
    await take(BLOCK, (c) => void parts.push(c))
    const h = Buffer.concat(parts)
    if (h.every((x) => x === 0)) break
    const text = (at: number, length: number) => h.subarray(at, at + length).toString('utf8').split('\0')[0]
    const sum = h.reduce((total, x, i) => total + (i >= 148 && i < 156 ? 0x20 : x), 0)
    if (parseInt(text(148, 8), 8) !== sum) throw new Error('The archive is damaged')
    const size = h[124] & 0x80 ? Number(h.readBigUInt64BE(128)) : parseInt(text(124, 12).trim() || '0', 8)
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('The archive is damaged')
    const prefix = text(345, 155)
    const type = h[156]
    const to = await open({ name: prefix ? `${prefix}/${text(0, 100)}` : text(0, 100), size, file: type === 0x30 || type === 0 })
    await take(size, to ?? (() => undefined))
    await take((BLOCK - (size % BLOCK)) % BLOCK, () => undefined)
  }
  // Read to the end, so a damaged tail is noticed.
  for (let next = await source.next(); !next.done; next = await source.next());
}
