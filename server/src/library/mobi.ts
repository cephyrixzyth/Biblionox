import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

/** The details a Kindle file (MOBI, AZW3) carries in its header, as stored. */
export interface MobiDetails {
  title?: string
  authors: string[]
  publisher?: string
  description?: string
  isbn?: string
  asin?: string
  subjects: string[]
  publishedDate?: string
  language?: string
}

interface Mobi {
  fullName: string
  /** Extra header records by type; a type can appear more than once. */
  extra: Map<number, Buffer[]>
  text(b: Buffer): string
  /** The nth picture in the book, counting from 0. */
  image(n: number): Buffer | null
}

const MAX_RECORDS = 65_535
/** The first record holds headers only; a cover picture is the largest thing read. */
const MAX_RECORD = 20 * 1024 * 1024
const NONE = 0xffffffff

const AUTHOR = 100
const PUBLISHER = 101
const DESCRIPTION = 103
const ISBN = 104
const SUBJECT = 105
const PUBLISHED = 106
const ASIN = 113
const COVER = 201
const THUMBNAIL = 202
const TITLE = 503
const LANGUAGE = 524

/** Reads the list of parts and the header, then only the parts `use` asks for. Null when it isn't a Kindle book. */
function openMobi<T>(file: string, use: (m: Mobi) => T): T | null {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch {
    return null
  }
  try {
    const size = fstatSync(fd).size
    const at = (length: number, position: number) => {
      if (length < 0 || position + length > size) return null
      const buf = Buffer.alloc(length)
      return readSync(fd, buf, 0, length, position) === length ? buf : null
    }
    const head = at(78, 0)
    // "BOOKMOBI" is the kind and maker every Mobipocket and Kindle book has.
    if (!head || head.toString('latin1', 60, 68) !== 'BOOKMOBI') return null
    const count = Math.min(head.readUInt16BE(76), MAX_RECORDS)
    const list = at(count * 8, 78)
    if (!list || !count) return null
    const record = (i: number) => {
      if (i < 0 || i >= count) return null
      const start = list.readUInt32BE(i * 8)
      const end = i + 1 < count ? list.readUInt32BE((i + 1) * 8) : size
      return end > start && end - start <= MAX_RECORD ? at(end - start, start) : null
    }
    const first = record(0)
    if (!first || first.length < 132 || first.toString('latin1', 16, 20) !== 'MOBI') return null
    const decoder = new TextDecoder(first.readUInt32BE(28) === 65001 ? 'utf-8' : 'windows-1252')
    const text = (b: Buffer) => decoder.decode(b).replace(/\0/g, '')
    const nameAt = first.readUInt32BE(84)
    const fullName = text(first.subarray(nameAt, nameAt + Math.min(first.readUInt32BE(88), 2000)))
    const firstImage = first.readUInt32BE(108)
    const extra: Mobi['extra'] = new Map()
    const exth = 16 + first.readUInt32BE(20)
    if (first.readUInt32BE(128) & 0x40 && exth + 12 <= first.length && first.toString('latin1', exth, exth + 4) === 'EXTH') {
      const records = first.readUInt32BE(exth + 8)
      for (let i = 0, p = exth + 12; i < records && p + 8 <= first.length; i++) {
        const length = first.readUInt32BE(p + 4)
        if (length < 8 || p + length > first.length) break
        const type = first.readUInt32BE(p)
        extra.set(type, [...(extra.get(type) ?? []), first.subarray(p + 8, p + length)])
        p += length
      }
    }
    return use({ fullName, extra, text, image: (n) => (firstImage === NONE ? null : record(firstImage + n)) })
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

export function mobiDetails(file: string): MobiDetails | null {
  return openMobi(file, (m) => {
    const all = (type: number) => (m.extra.get(type) ?? []).map(m.text)
    return {
      title: all(TITLE)[0] || m.fullName,
      authors: all(AUTHOR),
      publisher: all(PUBLISHER)[0],
      description: all(DESCRIPTION)[0],
      isbn: all(ISBN)[0],
      asin: all(ASIN)[0],
      subjects: all(SUBJECT),
      publishedDate: all(PUBLISHED)[0],
      language: all(LANGUAGE)[0]
    }
  })
}

/** The cover picture inside a Kindle file, or its thumbnail when that is all there is. */
export function mobiCover(file: string): Buffer | null {
  return openMobi(file, (m) => {
    for (const type of [COVER, THUMBNAIL]) {
      const value = m.extra.get(type)?.[0]
      const n = value?.length === 4 ? value.readUInt32BE(0) : NONE
      const picture = n === NONE ? null : m.image(n)
      if (picture) return picture
    }
    return null
  })
}
