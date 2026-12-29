import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { unzlibSync } from 'fflate'
import { packItems, type Entry, type EpubDetails, type Item } from '../documents/epub.js'
import { decodeEntities, esc } from '../documents/markup.js'
import { mobiDetails } from '../library/mobi.js'
import { epubOfHtml, type Stretch } from './pages.js'
import { openKindle, type KindleFile, type Part } from './records.js'

/** Kindle books (MOBI and AZW3) to EPUB. */

const LARGEST = 300 * 1024 * 1024

const kindOf = (b: Buffer): [ext: string, type: string] | null => {
  if (b[0] === 0xff && b[1] === 0xd8) return ['jpg', 'image/jpeg']
  if (b.toString('latin1', 0, 4) === '\x89PNG') return ['png', 'image/png']
  if (b.toString('latin1', 0, 4) === 'GIF8') return ['gif', 'image/gif']
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return ['webp', 'image/webp']
  if (b.toString('latin1', 0, 4) === 'OTTO') return ['otf', 'font/otf']
  if (b.toString('latin1', 0, 4) === 'wOFF') return ['woff', 'font/woff']
  if (b.length > 4 && (b.readUInt32BE(0) === 0x00010000 || b.toString('latin1', 0, 4) === 'true')) return ['ttf', 'font/ttf']
  return null
}

/** A font is kept packed and lightly scrambled; anything else is as it is. */
function plainResource(b: Buffer | null): Buffer | null {
  if (!b || b.toString('latin1', 0, 4) !== 'FONT' || b.length < 24) return b
  const flags = b.readUInt32BE(8)
  const data = Buffer.from(b.subarray(b.readUInt32BE(12)))
  if (flags & 2) {
    const keyLength = b.readUInt32BE(16)
    const key = b.subarray(b.readUInt32BE(20), b.readUInt32BE(20) + keyLength)
    if (key.length) for (let i = 0; i < Math.min(keyLength === 16 ? 1024 : 1040, data.length); i++) data[i] ^= key[i % key.length]
  }
  if (!(flags & 1)) return data
  try {
    return Buffer.from(unzlibSync(data))
  } catch {
    return null
  }
}

function details(file: string, data: Buffer, part: Part): EpubDetails {
  const d = mobiDetails(file)
  const plain = (s: string | undefined) => (s ? decodeEntities(s).trim() || undefined : undefined)
  return {
    id: createHash('sha256').update(data).digest('hex').slice(0, 32),
    title: plain(d?.title) ?? path.basename(file, path.extname(file)),
    authors: (d?.authors ?? []).map((a) => plain(a)).filter((a): a is string => !!a),
    publisher: plain(d?.publisher),
    description: plain(d?.description),
    isbn: d?.isbn?.replace(/[^0-9Xx]/g, '') || undefined,
    subjects: (d?.subjects ?? []).map((a) => plain(a)).filter((a): a is string => !!a),
    language: /^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(d?.language ?? '') ? d!.language : undefined,
    date: /^\d{4}(-\d\d(-\d\d)?)?/.exec(d?.publishedDate ?? '')?.[0],
    modified: statSync(file).mtime,
    rightToLeft: part.extra(527)?.toString('latin1') === 'rtl'
  }
}

const coverOf = (part: Part) => {
  for (const type of [201, 202]) {
    const v = part.extra(type)
    if (v?.length === 4 && v.readUInt32BE(0) !== 0xffffffff) return v.readUInt32BE(0)
  }
  return null
}

/** The contents of a book as its index lists them, with where each leads. */
function contentsOf<T>(part: Part, place: (tags: Map<number, number[]>) => T | null): { title: string; at: T; parent: number | null; row: number }[] {
  const { rows, words } = part.index(part.header(244))
  return rows.flatMap((r, row) => {
    const title = decodeEntities(words.get(r.tags.get(3)?.[0] ?? -1) ?? '').trim()
    const at = place(r.tags)
    return title && at !== null ? [{ title, at, parent: r.tags.get(21)?.[0] ?? null, row }] : []
  })
}

const LINK = /<a\b[^<>]*?\bfilepos\s*=\s*["']?(\d+)[^<>]*>/gi

/** The old kind: one long page of plain HTML, where links and the contents are counted in bytes. */
function fromOld(book: KindleFile, about: EpubDetails): Uint8Array {
  const { part } = book
  // One character to the byte, so places can be counted.
  const text = part.text.toString('latin1')
  /** A place inside a tag means the tag's start. */
  const settle = (at: number) => {
    const lt = text.lastIndexOf('<', at)
    return lt >= 0 && lt < at && text.indexOf('>', lt) >= at ? lt : Math.min(at, text.length)
  }
  const cuts = new Map<number, string | null>([[0, null]])
  for (const m of text.matchAll(/<\s*(?:mbp:)?pagebreak[^>]*>/gi)) cuts.set(m.index, null)
  let named: { title: string; at: number }[] = []
  try {
    named = contentsOf(part, (t) => t.get(1)?.[0] ?? null)
  } catch {
    // A book without a readable index still has its text.
  }
  const breaks = [...cuts.keys()].sort((a, b) => a - b)
  for (const e of named) {
    const at = settle(e.at)
    // A chapter that starts right after a page break starts with it.
    const before = breaks.findLast((b) => b <= at)
    const start = before !== undefined && !text.slice(before, at).replace(/<[^>]*>/g, '').trim() ? before : at
    if (!cuts.get(start)) cuts.set(start, e.title)
  }
  const marks = new Map<number, string>()
  for (const m of text.matchAll(LINK)) marks.set(settle(Number(m[1])), '')
  const decoder = new TextDecoder(part.encoding)
  const images = new Map<string, Uint8Array>()
  const names = new Map<number, string | null>()
  const picture = (n: number) => {
    if (!names.has(n)) {
      const data = book.resource(n)
      const kind = data && kindOf(data)
      const name = kind?.[1].startsWith('image/') ? `image-${n + 1}.${kind[0]}` : null
      if (name) images.set(name, data!)
      names.set(n, name)
    }
    return names.get(n)
  }
  const starts = [...cuts.keys()].sort((a, b) => a - b)
  const places = [...marks.keys()].sort((a, b) => a - b)
  let next = 0
  const stretches: Stretch[] = starts.map((from, i) => {
    const to = starts[i + 1] ?? text.length
    let html = ''
    let at = from
    for (; next < places.length && places[next] < to; next++) {
      if (places[next] < from) continue
      html += `${text.slice(at, places[next])}<a id="at${places[next]}"></a>`
      at = places[next]
    }
    html += text.slice(at, to)
    html = html
      .replace(LINK, (_all, n: string) => `<a href="#at${settle(Number(n))}">`)
      .replace(/<img\b[^>]*?\brecindex\s*=\s*["']?(\d+)[^>]*>/gi, (_all, n: string) => {
        const name = picture(Number(n) - 1)
        return name ? `<img src="${name}">` : ''
      })
    return { html: decoder.decode(Buffer.from(html, 'latin1')).replace(/\0/g, ''), title: cuts.get(from) && esc(cuts.get(from)!) }
  })
  const cover = coverOf(part)
  return epubOfHtml({ ...about, images, cover: (cover !== null && picture(cover)) || undefined }, stretches)
}

const pad = (n: number) => String(n).padStart(4, '0')

/** The new kind (AZW3): an EPUB taken apart. Its pages, style sheets and fonts are put back together. */
function fromNew(book: KindleFile, about: EpubDetails): Uint8Array {
  const { part } = book
  const flow = (n: number) => (part.flows[n] ? part.text.subarray(...part.flows[n]).toString('latin1') : '')
  const main = flow(0)
  const skeletons = part.index(part.header(252)).rows
  const pieces = part.index(part.header(248)).rows
  if (!skeletons.length) throw new Error('The Kindle book is damaged')

  // Each page is a frame with its pieces after it; a piece says where in the page it goes.
  const pages: { start: number; html: string }[] = []
  let p = 0
  for (const s of skeletons) {
    const [start, length] = s.tags.get(6) ?? [0, 0]
    let html = main.slice(start, start + length)
    let from = start + length
    for (let k = s.tags.get(1)?.[0] ?? 0; k > 0 && p < pieces.length; k--, p++) {
      const size = pieces[p].tags.get(6)?.[1] ?? 0
      const into = Number(pieces[p].name) - start
      html = html.slice(0, into) + main.slice(from, from + size) + html.slice(into)
      from += size
    }
    pages.push({ start, html })
  }
  const nameOf = (i: number) => `part-${pad(i + 1)}.xhtml`

  // Links lead to a piece and a distance into it. The nearest tag at or before that place is the
  // one meant; it gets a name if it has none. Names go in last, since they move what follows.
  const naming = pages.map(() => new Map<number, string>())
  const target = (piece: number, distance: number): string | null => {
    if (!pieces[piece]) return null
    const at = Number(pieces[piece].name) + distance
    const i = pages.findLastIndex((x) => x.start <= at)
    if (i < 0) return null
    const { start, html } = pages[i]
    const body = html.search(/<body\b/i)
    let lt = html.lastIndexOf('<', Math.min(at - start, html.length))
    while (lt > body && !/^<[a-z]/i.test(html.slice(lt, lt + 2))) lt = html.lastIndexOf('<', lt - 1)
    if (lt <= body) return nameOf(i)
    const tag = html.slice(lt, html.indexOf('>', lt) + 1)
    const own = /\sid\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]
    if (own) return `${nameOf(i)}#${own}`
    const made = naming[i].get(lt) ?? `at-${i + 1}-${lt}`
    naming[i].set(lt, made)
    return `${nameOf(i)}#${made}`
  }
  const POS = /kindle:pos:fid:([0-9a-v]+):off:([0-9a-v]+)/gi
  const targetOf = (fid: string, off: string) => target(parseInt(fid, 32), parseInt(off, 32))
  for (const x of pages) for (const m of x.html.matchAll(POS)) targetOf(m[1], m[2])

  const items = new Map<string, Item>()
  const files = new Map<string, string | null>()
  const embed = (n: number): string | null => {
    const key = `e${n}`
    if (!files.has(key)) {
      const data = plainResource(book.resource(n))
      const kind = data && kindOf(data)
      const name = kind ? `${kind[1].startsWith('font') ? 'font' : 'image'}-${pad(n + 1)}.${kind[0]}` : null
      if (name) items.set(name, { href: name, type: kind![1], data: data! })
      files.set(key, name)
    }
    return files.get(key)!
  }
  const EMBED = /kindle:embed:([0-9a-v]+)(?:\?mime=[-+.\w/]*)?/gi
  const FLOW = /kindle:flow:([0-9a-v]+)(?:\?mime=([-+.\w/]*))?/gi
  const embeds = (s: string) => s.replace(EMBED, (_all, n: string) => embed(parseInt(n, 32) - 1) ?? '')
  const style = (n: number) => {
    const name = `style-${pad(n)}.css`
    if (!items.has(name)) {
      const css = Buffer.from(embeds(flow(n)).replace(FLOW, (all, m: string) => (parseInt(m, 32) === n ? all : style(parseInt(m, 32)))), 'latin1')
      items.set(name, { href: name, type: 'text/css', data: css })
    }
    return name
  }

  // The contents, with what is under each entry. Named before the pages are finished.
  const entries = new Map<number, Entry>()
  const contents: Entry[] = []
  try {
    for (const e of contentsOf(part, (t) => (t.get(6) ? target(t.get(6)![0], t.get(6)![1] ?? 0) : null))) {
      const entry: Entry = { title: e.title, href: e.at }
      entries.set(e.row, entry)
      const above = e.parent === null ? undefined : entries.get(e.parent)
      if (above) (above.children ??= []).push(entry)
      else contents.push(entry)
    }
  } catch {
    // The pages can be read without them.
  }

  const decoder = new TextDecoder(part.encoding)
  const written = pages.map((x, i): Item => {
    let html = x.html
    for (const [at, name] of [...naming[i]].sort((a, b) => b[0] - a[0])) html = html.slice(0, at) + html.slice(at).replace(/^<[^\s/>]+/, (t) => `${t} id="${name}"`)
    html = html
      // Drawings wrap a picture, which only shows when the drawing is part of the page.
      .replace(/<img\b[^>]*?\bsrc\s*=\s*["']kindle:flow:([0-9a-v]+)\?mime=image\/svg\+xml["'][^>]*>/gi, (_all, n: string) => flow(parseInt(n, 32)).replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/gi, ''))
      .replace(/(<[^<>]*?)\said\s*=\s*(?:"[^"]*"|'[^']*')/gi, '$1')
      .replace(POS, (_all, f: string, o: string) => targetOf(f, o) ?? '')
      .replace(FLOW, (_all, n: string) => style(parseInt(n, 32)))
    html = embeds(html)
    const text = decoder.decode(Buffer.from(html, 'latin1')).replace(/\0/g, '')
    return { href: nameOf(i), type: 'application/xhtml+xml', data: Buffer.from(text, 'utf8'), page: true, properties: /<svg\b/i.test(text) ? 'svg' : undefined }
  })
  const cover = coverOf(part)
  const coverName = cover === null ? null : embed(cover)
  if (coverName?.startsWith('image')) items.get(coverName)!.properties = 'cover-image'
  if (!contents.length) contents.push({ title: about.title, href: nameOf(0) })
  return packItems(about, [...written, ...items.values()], contents)
}

export function kindleEpub(file: string): Uint8Array {
  if (statSync(file).size > LARGEST) throw new Error('The Kindle book is too big to convert')
  const data = readFileSync(file)
  const book = openKindle(data)
  const about = details(file, data, book.part)
  return book.part.version >= 8 ? fromNew(book, about) : fromOld(book, about)
}
