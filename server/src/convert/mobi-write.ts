import { randomBytes } from 'node:crypto'
import { blocksOf, cleanHtml, decodeEntities, esc } from '../documents/markup.js'
import { placeOf, type OpenEpub } from './from-epub.js'

/**
 * Writes a MOBI, which every Kindle opens from its USB storage, the oldest ones included. The
 * text keeps its headings, emphasis, lists, tables, pictures and links; style sheets and fonts
 * have no place in this format.
 */

const PIECE = 4096

/** PalmDOC packing: repeats within the last 2047 bytes, and a space joined to the letter after it. */
export function packPalm(data: Buffer): Buffer {
  const out: number[] = []
  /** Where each three bytes were last seen, latest last. */
  const seen = new Map<number, number[]>()
  const keyAt = (i: number) => (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]
  const note = (i: number) => {
    if (i + 2 >= data.length) return
    const k = keyAt(i)
    const l = seen.get(k)
    if (l) l.push(i)
    else seen.set(k, [i])
  }
  for (let i = 0; i < data.length; ) {
    let best = 0
    let from = 0
    if (i + 2 < data.length) {
      const l = seen.get(keyAt(i)) ?? []
      for (let k = l.length - 1; k >= 0 && k >= l.length - 32 && i - l[k] <= 2047; k--) {
        let n = 3
        while (n < 10 && i + n < data.length && data[l[k] + n] === data[i + n]) n++
        if (n > best) {
          best = n
          from = l[k]
        }
      }
    }
    if (best >= 3) {
      const pair = 0x8000 | ((i - from) << 3) | (best - 3)
      out.push(pair >> 8, pair & 0xff)
      for (let k = 0; k < best; k++) note(i + k)
      i += best
      continue
    }
    const b = data[i]
    const next = data[i + 1]
    if (b === 0x20 && next >= 0x40 && next < 0x80) {
      out.push(next ^ 0x80)
      note(i)
      note(i + 1)
      i += 2
    } else if (b === 0 || (b >= 9 && b < 0x80)) {
      out.push(b)
      note(i++)
    } else {
      // Bytes that would be taken for something else go in short runs with their count before them.
      let n = 1
      while (n < 8 && i + n < data.length && (data[i + n] >= 0x80 || (data[i + n] > 0 && data[i + n] < 9))) n++
      out.push(n, ...data.subarray(i, i + n))
      for (let k = 0; k < n; k++) note(i + k)
      i += n
    }
  }
  return Buffer.from(out)
}

const LANGUAGES: Record<string, number> = { ar: 1, bg: 2, ca: 3, zh: 4, cs: 5, da: 6, de: 7, el: 8, en: 9, es: 10, fi: 11, fr: 12, he: 13, hu: 14, is: 15, it: 16, ja: 17, ko: 18, nl: 19, no: 20, nb: 20, pl: 21, pt: 22, ro: 24, ru: 25, hr: 26, sk: 27, sq: 28, sv: 29, th: 30, tr: 31, uk: 34, sl: 36, et: 37, lv: 38, lt: 39, vi: 42 }

const u16 = (n: number) => {
  const b = Buffer.alloc(2)
  b.writeUInt16BE(n)
  return b
}
const u32 = (...n: number[]) => {
  const b = Buffer.alloc(4 * n.length)
  n.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4))
  return b
}

function pictureKind(b: Uint8Array): boolean {
  return (b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0x47 && b[1] === 0x49)
}

export function packMobi(book: OpenEpub): Uint8Array {
  const pictures: Uint8Array[] = []
  const numbers = new Map<string, number>()
  const picture = (href: string): number | null => {
    const known = numbers.get(href)
    if (known) return known
    const data = book.files[href]
    if (!data || !pictureKind(data)) return null
    pictures.push(data)
    numbers.set(href, pictures.length)
    return pictures.length
  }

  // Links are counted in bytes from the start of the text, so they are filled in at the end:
  // until then each has a stand-in of the same length.
  const places = new Map<string, number>()
  const links: { at: number; to: string }[] = []
  const parts: Buffer[] = []
  let size = 0
  const put = (s: string) => {
    const b = Buffer.from(s, 'utf8')
    parts.push(b)
    size += b.length
  }
  const BLANK = '0000000000'
  const link = (to: string) => {
    put('<a filepos=')
    links.push({ at: size, to })
    put(`${BLANK}>`)
  }

  put('<html><head><guide><reference type="toc" title="Contents" filepos=')
  links.push({ at: size, to: '\0contents' })
  put(`${BLANK} /></guide></head><body>`)
  const ids = new Map<string, string>()
  const back = new Map<string, string>()
  const named = (place: string) => {
    let name = ids.get(place)
    if (!name) {
      name = `n${ids.size}`
      ids.set(place, name)
      back.set(name, place)
    }
    return name
  }
  book.pages.forEach((p, i) => {
    if (i) put('<mbp:pagebreak/>')
    places.set(p.href, size)
    const shown = new Set<string>()
    const body = (/<body\b[^>]*>([\s\S]*?)(<\/body>|$)/i.exec(p.html)?.[1] ?? p.html)
      // A picture inside a drawing, which is how many covers are made.
      .replace(/<svg\b[\s\S]*?<\/svg>/gi, (svg) => {
        const src = /<image\b[^>]*?href\s*=\s*["']([^"']+)["']/i.exec(svg)?.[1]
        return src ? `<img src="${src}">` : ''
      })
      .replace(/(<img\b[^>]*?\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (_all, head: string, a?: string, b?: string) => {
        const place = placeOf(p.href, decodeEntities(a ?? b ?? ''))
        if (picture(place)) shown.add(place)
        return `${head}"${esc(place)}"`
      })
      // Links and the places they lead to get names that hold for the whole book.
      .replace(/(<a\b[^>]*?\shref\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (all, head: string, a?: string, b?: string) => {
        const to = decodeEntities(a ?? b ?? '')
        return /^[a-z][-+.a-z0-9]*:/i.test(to) ? all : `${head}"#${named(placeOf(p.href, to))}"`
      })
      .replace(/(<[a-z][^<>]*?\s(?:id|name)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (_all, head: string, a?: string, b?: string) => `${head}"${named(`${p.href}#${decodeEntities(a ?? b ?? '')}`)}"`)
    const text = blocksOf(cleanHtml(body, shown, true)).join('')
    let at = 0
    for (const m of text.matchAll(/<span id="([^"]*)"><\/span>|<a href="#([^"]*)">|<img src="([^"]*)" alt="([^"]*)"\/>/g)) {
      put(text.slice(at, m.index))
      at = m.index + m[0].length
      if (m[1] !== undefined) {
        const place = back.get(m[1])
        if (place && !places.has(place)) places.set(place, size)
      } else if (m[2] !== undefined) link(back.get(m[2]) ?? '')
      else put(`<img recindex="${String(picture(decodeEntities(m[3]))).padStart(5, '0')}" alt="${m[4]}">`)
    }
    put(text.slice(at))
  })
  put('<mbp:pagebreak/>')
  places.set('\0contents', size)
  put('<h2>Contents</h2>')
  const listed = book.contents.length ? book.contents : book.pages.map((p, i) => ({ title: `${i + 1}`, href: p.href, level: 0 }))
  for (const e of listed) {
    put(`<p width="${e.level * 2}em">`)
    link(e.href)
    put(`${esc(decodeEntities(e.title))}</a></p>`)
  }
  put('</body></html>')
  const text = Buffer.concat(parts)
  for (const l of links) {
    const to = places.get(l.to) ?? places.get(l.to.split('#')[0]) ?? 0
    text.write(String(to).padStart(10, '0'), l.at, 'latin1')
  }

  // The text in pieces of one size. A letter that falls across two pieces is given to the first
  // whole, after its packed text, with a count of the bytes borrowed.
  const pieces: Buffer[] = []
  for (let at = 0; at < text.length; at += PIECE) {
    const end = Math.min(at + PIECE, text.length)
    let extra = 0
    while (end + extra < text.length && (text[end + extra] & 0xc0) === 0x80) extra++
    pieces.push(Buffer.concat([packPalm(text.subarray(at, end)), text.subarray(end, end + extra), Buffer.from([extra])]))
  }

  const cover = book.cover ? picture(book.cover) : null
  const extras: Buffer[] = []
  const extra = (type: number, value: string | Buffer | undefined) => {
    if (!value) return
    const b = typeof value === 'string' ? Buffer.from(value, 'utf8') : value
    extras.push(Buffer.concat([u32(type, b.length + 8), b]))
  }
  for (const a of book.authors) extra(100, a)
  extra(101, book.publisher)
  extra(103, book.description)
  extra(104, book.isbn)
  for (const s of book.subjects) extra(105, s)
  extra(106, book.date)
  // Shown among the books, not the documents.
  extra(501, 'EBOK')
  extra(503, book.title)
  extra(524, book.language)
  if (cover) extra(201, u32(cover - 1))
  const listOfExtras = Buffer.concat(extras)
  const padding = Buffer.alloc((4 - (listOfExtras.length % 4)) % 4)
  const exth = Buffer.concat([Buffer.from('EXTH'), u32(12 + listOfExtras.length, extras.length), listOfExtras, padding])

  const NONE = 0xffffffff
  const title = Buffer.from(book.title, 'utf8').subarray(0, 600)
  const firstPicture = pieces.length + 1
  const last = pieces.length + pictures.length
  const header = Buffer.alloc(232)
  header.write('MOBI', 0, 'latin1')
  const set = (at: number, v: number) => header.writeUInt32BE(v >>> 0, at - 16)
  set(20, 232)
  set(24, 2)
  set(28, 65001)
  randomBytes(4).copy(header, 32 - 16)
  set(36, 6)
  for (let at = 40; at < 80; at += 4) set(at, NONE)
  set(80, firstPicture)
  set(84, 16 + 232 + exth.length)
  set(88, title.length)
  set(92, LANGUAGES[(book.language ?? '').slice(0, 2).toLowerCase()] ?? 0)
  set(104, 6)
  set(108, pictures.length ? firstPicture : NONE)
  set(128, 0x50)
  set(168, NONE)
  header.writeUInt16BE(1, 192 - 16)
  header.writeUInt16BE(last, 194 - 16)
  set(196, 1)
  set(200, last + 2)
  set(204, 1)
  set(208, last + 1)
  set(212, 1)
  set(224, NONE)
  set(232, NONE)
  set(236, NONE)
  // One extra byte or more follows each piece: the letter it borrowed.
  set(240, 1)
  set(244, NONE)
  const first = Buffer.concat([u16(2), u16(0), u32(text.length), u16(pieces.length), u16(PIECE), u32(0), header, exth, title, Buffer.alloc(8192)])
  const flis = Buffer.concat([Buffer.from('FLIS'), u32(8), u16(65), u16(0), u32(0, NONE), u16(1), u16(3), u32(3, 1, NONE)])
  const fcis = Buffer.concat([Buffer.from('FCIS'), u32(20, 16, 1, 0, text.length, 0, 32, 8), u16(1), u16(1), u32(0)])
  const records: Uint8Array[] = [first, ...pieces, ...pictures, flis, fcis, Buffer.from([0xe9, 0x8e, 0x0d, 0x0a])]
  if (records.length > 65_000) throw new Error('The book is too big to convert')

  const head = Buffer.alloc(78)
  const short = book.title.normalize('NFKD').replace(/[^\w-]+/g, '_').slice(0, 31) || 'Book'
  head.write(short, 0, 'latin1')
  // Seconds since 1904, as this old container counts them.
  const now = Math.floor(Date.now() / 1000) + 2082844800
  head.writeUInt32BE(now >>> 0, 36)
  head.writeUInt32BE(now >>> 0, 40)
  head.write('BOOKMOBI', 60, 'latin1')
  head.writeUInt32BE(records.length * 2 - 1, 68)
  head.writeUInt16BE(records.length, 76)
  const table: Buffer[] = []
  let at = 78 + records.length * 8 + 2
  records.forEach((r, i) => {
    table.push(u32(at, i * 2))
    at += r.length
  })
  return Buffer.concat([head, ...table, Buffer.alloc(2), ...records])
}
