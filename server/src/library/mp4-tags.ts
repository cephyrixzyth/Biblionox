import { closeSync, createReadStream, createWriteStream, fstatSync, openSync, readSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'

/**
 * MP4 keeps covers and the usual tags in the iTunes list (`ilst`). ffmpeg either writes that list,
 * dropping every tag it has no atom for (series, ASIN, narrator), or writes its own key list, which
 * keeps all tags but loses the covers. So ffmpeg writes the iTunes list, and the rest is added here
 * as the named atoms that other audiobook tools use for them.
 */

interface Box {
  type: string
  start: number
  header: number
  size: number
}

const PARENTS = new Set(['trak', 'mdia', 'minf', 'stbl'])

function boxes(buf: Buffer, from: number, to: number): Box[] {
  const out: Box[] = []
  for (let at = from; at + 8 <= to; ) {
    const size = buf.readUInt32BE(at)
    if (size < 8 || at + size > to) throw new Error('The MP4 header is damaged')
    out.push({ type: buf.toString('latin1', at + 4, at + 8), start: at, header: 8, size })
    at += size
  }
  return out
}

function topBoxes(fd: number): Box[] {
  const end = fstatSync(fd).size
  const out: Box[] = []
  const head = Buffer.alloc(16)
  for (let at = 0; at < end; ) {
    if (readSync(fd, head, 0, 16, at) < 8) throw new Error('The MP4 file is cut short')
    const short = head.readUInt32BE(0)
    const size = short === 1 ? Number(head.readBigUInt64BE(8)) : short === 0 ? end - at : short
    if (size < 8 || at + size > end) throw new Error('The MP4 file is damaged')
    out.push({ type: head.toString('latin1', 4, 8), start: at, header: short === 1 ? 16 : 8, size })
    at += size
  }
  return out
}

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length + 8, 0)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}

function namedAtom(name: string, value: string): Buffer {
  const none = Buffer.alloc(4)
  const text = Buffer.from([0, 0, 0, 1])
  return box('----', box('mean', none, Buffer.from('com.apple.iTunes')), box('name', none, Buffer.from(name)), box('data', text, none, Buffer.from(value)))
}

function withTags(moov: Buffer, tags: Record<string, string>): Buffer {
  const extra = Buffer.concat(Object.entries(tags).map(([k, v]) => namedAtom(k, v)))
  const path: Box[] = [{ type: 'moov', start: 0, header: 8, size: moov.length }]
  for (const type of ['udta', 'meta', 'ilst']) {
    const parent = path[path.length - 1]
    // `meta` has a version field before its children.
    const inside = parent.start + parent.header + (parent.type === 'meta' ? 4 : 0)
    const found = boxes(moov, inside, parent.start + parent.size).find((b) => b.type === type)
    if (!found) throw new Error('The MP4 file has no tag list')
    path.push(found)
  }
  const ilst = path[path.length - 1]
  const end = ilst.start + ilst.size
  const out = Buffer.concat([moov.subarray(0, end), extra, moov.subarray(end)])
  for (const b of path) out.writeUInt32BE(b.size + extra.length, b.start)
  return out
}

/** Moves every chunk offset by what `shift` says. False when one no longer fits its 32-bit table. */
function moveChunks(moov: Buffer, shift: (offset: number) => number): boolean {
  const walk = (from: number, to: number): boolean =>
    boxes(moov, from, to).every((b) => {
      if (PARENTS.has(b.type)) return walk(b.start + b.header, b.start + b.size)
      if (b.type !== 'stco' && b.type !== 'co64') return true
      const count = moov.readUInt32BE(b.start + 12)
      for (let i = 0; i < count; i++) {
        if (b.type === 'co64') {
          const at = b.start + 16 + i * 8
          const old = Number(moov.readBigUInt64BE(at))
          moov.writeBigUInt64BE(BigInt(old + shift(old)), at)
        } else {
          const at = b.start + 16 + i * 4
          const old = moov.readUInt32BE(at)
          const now = old + shift(old)
          if (now > 0xffffffff) return false
          moov.writeUInt32BE(now, at)
        }
      }
      return true
    })
  return walk(8, moov.length)
}

/**
 * Copies an MP4 whose index comes last (as ffmpeg writes it without `faststart`), adding the tags
 * and putting the index first so playing can start before the whole file is there.
 */
export async function copyMp4WithTags(from: string, to: string, tags: Record<string, string>): Promise<void> {
  const fd = openSync(from, 'r')
  let top: Box[]
  let moov: Buffer
  try {
    top = topBoxes(fd)
    const index = top[top.length - 1]
    if (index?.type !== 'moov' || index.header !== 8 || top[0].type !== 'ftyp') throw new Error('The MP4 file is laid out in an unexpected way')
    const old = Buffer.alloc(index.size)
    readSync(fd, old, 0, old.length, index.start)
    moov = withTags(old, tags)
  } finally {
    closeSync(fd)
  }
  const ftypEnd = top[0].size
  const moovStart = top[top.length - 1].start
  const first = Buffer.from(moov)
  const fits = moveChunks(first, () => first.length)
  const out = createWriteStream(to)
  const copy = (start: number, end: number) => (end > start ? pipeline(createReadStream(from, { start, end: end - 1 }), out, { end: false }) : Promise.resolve())
  const write = (b: Buffer) => new Promise<void>((resolve, reject) => out.write(b, (err) => (err ? reject(err) : resolve())))
  try {
    await copy(0, ftypEnd)
    if (fits) await write(first)
    await copy(ftypEnd, moovStart)
    // Close to 4 GB the offsets don't fit: leave the index last, where they needn't change.
    if (!fits) await write(moov)
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())))
  } catch (err) {
    out.destroy()
    throw err
  }
}
