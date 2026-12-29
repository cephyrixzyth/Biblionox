/**
 * The container of Kindle books (MOBI, AZW3): a list of records, the first with the book's
 * header, then its text in small packed pieces, then its indexes, pictures and fonts.
 */

const NONE = 0xffffffff
/** Text unpacks to at most this much, whatever the file claims. */
const MOST_TEXT = 200 * 1024 * 1024

export const LOCKED = "This Kindle book is locked, so it can't be converted"
const damaged = () => new Error('The Kindle book is damaged')

export type Unpack = (data: Buffer) => Buffer

/** Undoes PalmDOC packing: plain bytes, short copies of what came before, and joined spaces. */
export function unpackPalm(data: Buffer): Buffer {
  const out: number[] = []
  for (let i = 0; i < data.length; ) {
    const b = data[i++]
    if (b === 0 || (b >= 9 && b < 0x80)) out.push(b)
    else if (b < 9) {
      for (let k = 0; k < b && i < data.length; k++) out.push(data[i++])
    } else if (b >= 0xc0) out.push(0x20, b ^ 0x80)
    else {
      const pair = ((b << 8) | (data[i++] ?? 0)) & 0x3fff
      const back = pair >> 3
      if (!back || back > out.length) continue
      for (let k = 0; k < (pair & 7) + 3; k++) out.push(out[out.length - back])
    }
  }
  return Buffer.from(out)
}

/** The other packing: codes of varying length that stand for phrases, which can be packed too. */
export function unpackHuff(huff: Buffer, phrases: Buffer[]): Unpack {
  if (huff.toString('latin1', 0, 4) !== 'HUFF') throw damaged()
  const quick = huff.readUInt32BE(8)
  const slow = huff.readUInt32BE(12)
  /** The codes of one length lie between these, set to the left of 32 bits. */
  const lowest = [0]
  const highest = [0]
  for (let len = 1; len <= 32; len++) {
    lowest[len] = huff.readUInt32BE(slow + (len - 1) * 8) * 2 ** (32 - len)
    highest[len] = (huff.readUInt32BE(slow + (len - 1) * 8 + 4) + 1) * 2 ** (32 - len) - 1
  }
  const words: { data: Buffer; plain: boolean; busy?: boolean }[] = []
  for (const r of phrases) {
    if (r.toString('latin1', 0, 4) !== 'CDIC') throw damaged()
    const n = Math.min(2 ** r.readUInt32BE(12), r.readUInt32BE(8) - words.length)
    for (let i = 0; i < n; i++) {
      const at = 16 + r.readUInt16BE(16 + i * 2)
      const head = r.readUInt16BE(at)
      words.push({ data: r.subarray(at + 2, at + 2 + (head & 0x7fff)), plain: !!(head & 0x8000) })
    }
  }
  const unpack = (data: Buffer): Buffer => {
    const out: Buffer[] = []
    const bits = data.length * 8
    const byte = (i: number) => data[i] ?? 0
    for (let at = 0; at < bits; ) {
      const p = at >> 3
      const five = (((byte(p) << 24) >>> 0) + (byte(p + 1) << 16) + (byte(p + 2) << 8) + byte(p + 3)) * 256 + byte(p + 4)
      const code = Math.floor(five / 2 ** (8 - (at & 7))) % 2 ** 32
      const entry = huff.readUInt32BE(quick + Math.floor(code / 2 ** 24) * 4)
      let len = entry & 0x1f
      let top = ((entry >>> 8) + 1) * 2 ** (32 - len) - 1
      if (!(entry & 0x80)) {
        while (len < 32 && code < lowest[len]) len++
        top = highest[len]
      }
      if (!len) throw damaged()
      at += len
      if (at > bits) break
      const word = words[Math.floor((top - code) / 2 ** (32 - len))]
      if (!word || word.busy) throw damaged()
      if (!word.plain) {
        word.busy = true
        word.data = unpack(word.data)
        word.plain = true
        word.busy = false
      }
      out.push(word.data)
    }
    return Buffer.concat(out)
  }
  return unpack
}

/** A number written seven bits to the byte; the last byte has its top bit set. */
function varLength(b: Buffer, at: number): [value: number, next: number] {
  let value = 0
  for (let k = 0; k < 5 && at < b.length; k++) {
    const x = b[at++]
    value = value * 128 + (x & 0x7f)
    if (x & 0x80) break
  }
  return [value, at]
}

/** Takes off what follows the text in a record: index notes, and the rest of a letter cut in two. */
function trimEnd(record: Buffer, flags: number): Buffer {
  let end = record.length
  for (let f = flags >>> 1; f; f >>>= 1) {
    if (!(f & 1)) continue
    let size = 0
    for (let k = Math.max(0, end - 4); k < end; k++) {
      if (record[k] & 0x80) size = 0
      size = size * 128 + (record[k] & 0x7f)
    }
    end = Math.max(0, end - size)
  }
  if (flags & 1 && end) end = Math.max(0, end - ((record[end - 1] & 3) + 1))
  return record.subarray(0, end)
}

export interface IndexRow {
  name: string
  tags: Map<number, number[]>
}

/** Where a book starts among the records: a file can hold an old and a new version of one book. */
export interface Part {
  version: number
  /** The text as stored: bytes, since places in the book are counted in bytes. */
  text: Buffer
  encoding: 'utf-8' | 'windows-1252'
  /** The new kind keeps style sheets and drawings after the text; these are where each starts and ends. */
  flows: [number, number][]
  record(n: number): Buffer | null
  /** A number from the header, or null when it is left out. */
  header(at: number): number | null
  extra(type: number): Buffer | undefined
  index(at: number | null): { rows: IndexRow[]; words: Map<number, string> }
}

export interface KindleFile {
  /** The version to read: the new one when the file holds both. */
  part: Part
  /** Pictures and fonts, counted from 0. */
  resource(n: number): Buffer | null
}

function parts(file: Buffer) {
  if (file.length < 78 || file.toString('latin1', 60, 68) !== 'BOOKMOBI') throw new Error("This isn't a Kindle book that can be read")
  const count = file.readUInt16BE(76)
  if (78 + count * 8 > file.length) throw damaged()
  const start = (i: number) => file.readUInt32BE(78 + i * 8)
  return (i: number): Buffer | null => {
    if (i < 0 || i >= count) return null
    const to = i + 1 < count ? start(i + 1) : file.length
    return to > start(i) && to <= file.length ? file.subarray(start(i), to) : null
  }
}

function readPart(all: (i: number) => Buffer | null, from: number): Part {
  const record = (n: number) => all(from + n)
  const h = record(0)
  if (!h || h.length < 132 || h.toString('latin1', 16, 20) !== 'MOBI') throw damaged()
  if (h.readUInt16BE(12)) throw new Error(LOCKED)
  const length = h.readUInt32BE(20)
  const header = (at: number) => {
    if (at + 4 > 16 + length || at + 4 > h.length) return null
    const v = h.readUInt32BE(at)
    return v === NONE ? null : v
  }
  const version = h.readUInt32BE(36)
  const encoding = h.readUInt32BE(28) === 65001 ? 'utf-8' : 'windows-1252'

  const extras = new Map<number, Buffer>()
  const exth = 16 + length
  if (h.readUInt32BE(128) & 0x40 && exth + 12 <= h.length && h.toString('latin1', exth, exth + 4) === 'EXTH') {
    for (let i = 0, p = exth + 12; i < h.readUInt32BE(exth + 8) && p + 8 <= h.length; i++) {
      const size = h.readUInt32BE(p + 4)
      if (size < 8 || p + size > h.length) break
      if (!extras.has(h.readUInt32BE(p))) extras.set(h.readUInt32BE(p), h.subarray(p + 8, p + size))
      p += size
    }
  }

  const packing = h.readUInt16BE(0)
  let unpack: Unpack
  if (packing === 1) unpack = (d) => d
  else if (packing === 2) unpack = unpackPalm
  else if (packing === 17480) {
    const first = h.readUInt32BE(112)
    const codes = Array.from({ length: Math.min(h.readUInt32BE(116), 1000) }, (_, i) => record(first + i))
    if (codes.some((c) => !c) || !codes.length) throw damaged()
    unpack = unpackHuff(codes[0]!, codes.slice(1) as Buffer[])
  } else throw damaged()

  const flags = (version >= 5 && header(240)) || 0
  const text: Buffer[] = []
  let total = 0
  for (let i = 1; i <= h.readUInt16BE(8); i++) {
    const r = record(i)
    if (!r) throw damaged()
    const piece = unpack(trimEnd(r, flags))
    total += piece.length
    if (total > MOST_TEXT) throw new Error('The Kindle book is too big to convert')
    text.push(piece)
  }
  const whole = Buffer.concat(text)

  let flows: Part['flows'] = [[0, whole.length]]
  const fdst = version >= 8 ? header(192) : null
  const table = fdst === null ? null : record(fdst)
  if (table?.toString('latin1', 0, 4) === 'FDST') {
    flows = Array.from({ length: Math.min(table.readUInt32BE(8), Math.floor((table.length - 12) / 8)) }, (_, i) => [table.readUInt32BE(12 + i * 8), table.readUInt32BE(16 + i * 8)])
  }

  const index: Part['index'] = (at) => {
    const rows: IndexRow[] = []
    const words = new Map<number, string>()
    const head = at === null ? null : record(at)
    if (!head || head.toString('latin1', 0, 4) !== 'INDX') return { rows, words }
    const decoder = new TextDecoder(head.readUInt32BE(28) === 65001 ? 'utf-8' : 'windows-1252')
    const records = head.readUInt32BE(24)
    const tagx = head.readUInt32BE(4)
    if (head.toString('latin1', tagx, tagx + 4) !== 'TAGX') throw damaged()
    const controls = head.readUInt32BE(tagx + 8)
    const tagTable: number[][] = []
    for (let p = tagx + 12; p + 4 <= tagx + head.readUInt32BE(tagx + 4); p += 4) tagTable.push([...head.subarray(p, p + 4)])
    for (let i = 0; i < head.readUInt32BE(52); i++) {
      const r = record(at! + records + 1 + i)
      if (!r) break
      for (let p = 0; p < r.length; ) {
        const [size, next] = varLength(r, p)
        if (next + size > r.length) break
        words.set(i * 0x10000 + p, decoder.decode(r.subarray(next, next + size)))
        p = next + size
      }
    }
    for (let i = 1; i <= records; i++) {
      const r = record(at! + i)
      if (!r || r.toString('latin1', 0, 4) !== 'INDX') throw damaged()
      const list = r.readUInt32BE(20)
      for (let j = 0; j < r.readUInt32BE(24); j++) {
        const p = r.readUInt16BE(list + 4 + j * 2)
        const name = r.toString('latin1', p + 1, p + 1 + r[p])
        const control = p + 1 + r[p]
        let next = control + controls
        let c = control
        const due: { tag: number; count?: number; bytes?: number; each: number }[] = []
        for (const [tag, each, mask, end] of tagTable) {
          if (end & 1) {
            c++
            continue
          }
          const value = r[c] & mask
          if (!value) continue
          const many = (mask & (mask - 1)) !== 0
          if (many && value === mask) {
            const [bytes, n] = varLength(r, next)
            next = n
            due.push({ tag, bytes, each })
          } else due.push({ tag, count: value >> (31 - Math.clz32(mask & -mask)), each })
        }
        const tags: IndexRow['tags'] = new Map()
        for (const d of due) {
          const values: number[] = []
          const stop = d.bytes === undefined ? Infinity : next + d.bytes
          const most = d.count === undefined ? Infinity : d.count * d.each
          while (values.length < most && next < stop && next < r.length) {
            const [v, n] = varLength(r, next)
            values.push(v)
            next = n
          }
          tags.set(d.tag, values)
        }
        rows.push({ name, tags })
      }
    }
    return { rows, words }
  }

  return { version, text: whole, encoding, flows, record, header, extra: (t) => extras.get(t), index }
}

export function openKindle(file: Buffer): KindleFile {
  const all = parts(file)
  const old = readPart(all, 0)
  let part = old
  const boundary = old.extra(121)
  if (old.version < 8 && boundary?.length === 4 && boundary.readUInt32BE(0) !== NONE) {
    try {
      const other = readPart(all, boundary.readUInt32BE(0))
      if (other.version >= 8) part = other
    } catch {
      // The old version is a whole book too.
    }
  }
  // Both versions share one set of pictures, counted from the start of the file.
  const first = old.header(108)
  return { part, resource: (n) => (first === null || n < 0 ? null : all(first + n)) }
}
