import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { decodeEntities, esc } from '../documents/markup.js'
import { epubOfHtml, type Stretch } from './pages.js'

/** FictionBook (FB2) to EPUB. */

const LARGEST = 100 * 1024 * 1024

interface Node {
  name: string
  attrs: Record<string, string>
  children: Node[]
  text: string
}
type Raw = Record<string, unknown> & { ':@'?: Record<string, string> }

const node = (raw: Raw): Node => {
  const name = Object.keys(raw).find((k) => k !== ':@') ?? ''
  if (name === '#text') return { name, attrs: {}, children: [], text: decodeEntities(String(raw[name])) }
  return { name, attrs: raw[':@'] ?? {}, children: (raw[name] as Raw[]).map(node), text: '' }
}
const kids = (n: Node | undefined, name: string) => n?.children.filter((c) => c.name === name) ?? []
const kid = (n: Node | undefined, name: string) => kids(n, name)[0] as Node | undefined
const textOf = (n: Node | undefined): string => (n ? n.text + n.children.map(textOf).join(n.name === 'title' ? ' ' : '') : '')
const said = (n: Node | undefined) => textOf(n).replace(/\s+/g, ' ').trim() || undefined

/** The text by the encoding the file names in its first line; many older books aren't UTF-8. */
export function decodeXml(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data)
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data)
  const named = /^[^>]*\bencoding\s*=\s*["']([\w-]+)["']/.exec(Buffer.from(data.subarray(0, 200)).toString('latin1'))?.[1]
  try {
    return new TextDecoder(named ?? 'utf-8').decode(data)
  } catch {
    return new TextDecoder().decode(data)
  }
}

const SAME: Record<string, string> = { strong: 'strong', emphasis: 'em', strikethrough: 's', sub: 'sub', sup: 'sup', code: 'code', table: 'table', tr: 'tr', td: 'td', th: 'th' }
const QUOTED = new Set(['epigraph', 'cite', 'poem', 'stanza', 'annotation'])

export function fb2Epub(file: string): Uint8Array {
  if (statSync(file).size > LARGEST) throw new Error('The FictionBook is too big to convert')
  const data = readFileSync(file)
  const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, trimValues: false, processEntities: false, unpairedTags: [] })
  let root: Node | undefined
  try {
    root = (parser.parse(decodeXml(data)) as Raw[]).map(node).find((n) => n.name === 'FictionBook')
  } catch (e) {
    throw new Error('The FictionBook is damaged', { cause: e })
  }
  if (!root) throw new Error('The FictionBook is damaged')

  const images = new Map<string, Uint8Array>()
  const names = new Map<string, string>()
  for (const b of kids(root, 'binary')) {
    const ext = /png|gif|webp/i.exec(b.attrs['content-type'] ?? '')?.[0].toLowerCase() ?? 'jpg'
    const bytes = Buffer.from(textOf(b), 'base64')
    if (!b.attrs.id || !bytes.length) continue
    const name = `image-${images.size + 1}.${ext}`
    images.set(name, bytes)
    names.set(b.attrs.id, name)
  }
  const pictureOf = (n: Node | undefined) => (n ? names.get((n.attrs.href ?? '').replace(/^#/, '')) : undefined)

  const mark = (n: Node) => (n.attrs.id ? `<a id="${esc(n.attrs.id)}"></a>` : '')
  const inner = (n: Node, depth: number): string => n.children.map((c) => html(c, depth)).join('')
  /** `depth` is how many sections deep the text is, which sets the size of its headings. */
  const html = (n: Node, depth: number): string => {
    if (n.name === '#text') return esc(n.text)
    if (n.name === 'section') return mark(n) + inner(n, depth + 1)
    if (n.name === 'title') {
      const h = `h${Math.min(Math.max(depth, 1), 6)}`
      return `<${h}>${mark(n)}${n.children.filter((c) => c.name === 'p').map((c) => inner(c, depth)).join('<br>')}</${h}>`
    }
    if (n.name === 'subtitle') return `<p>${mark(n)}<strong>${inner(n, depth)}</strong></p>`
    if (n.name === 'p') return `<p>${mark(n)}${inner(n, depth)}</p>`
    if (n.name === 'v') return `${mark(n)}${inner(n, depth)}<br>`
    if (n.name === 'stanza') return `<p>${mark(n)}${inner(n, depth)}</p>`
    if (n.name === 'text-author' || n.name === 'date') return `<p><em>${inner(n, depth)}</em></p>`
    if (n.name === 'empty-line') return '<br>'
    if (n.name === 'image') {
      const src = pictureOf(n)
      return src ? `<img src="${src}" alt="${esc(n.attrs.alt ?? '')}">` : ''
    }
    if (n.name === 'a') return `<a href="${esc(n.attrs.href ?? '')}">${inner(n, depth)}</a>`
    if (QUOTED.has(n.name)) return `<blockquote>${mark(n)}${inner(n, depth)}</blockquote>`
    const same = SAME[n.name]
    return same ? `<${same}>${inner(n, depth)}</${same}>` : inner(n, depth)
  }

  const about = kid(kid(root, 'description'), 'title-info')
  const published = kid(kid(root, 'description'), 'publish-info')
  const title = said(kid(about, 'book-title')) ?? path.basename(file, path.extname(file))
  const cover = pictureOf(kid(kid(about, 'coverpage'), 'image'))
  const stretches: Stretch[] = []
  if (cover) stretches.push({ html: `<img src="${cover}">`, title })
  for (const body of kids(root, 'body')) {
    // Each outermost section is a chapter of its own; what comes before them is the opening page.
    const before = body.children.filter((c) => c.name !== 'section')
    const opening = before.map((c) => html(c, 1)).join('')
    if (opening.trim()) stretches.push({ html: opening, title: esc(said(kid(body, 'title')) ?? '') })
    for (const s of kids(body, 'section')) stretches.push({ html: html(s, 0), title: esc(said(kid(s, 'title')) ?? '') })
  }
  const authors = kids(about, 'author')
    .map((a) => ['first-name', 'middle-name', 'last-name'].map((n) => said(kid(a, n))).filter(Boolean).join(' ') || said(kid(a, 'nickname')))
    .filter((a): a is string => !!a)
  const year = said(kid(published, 'year'))
  return epubOfHtml(
    {
      id: createHash('sha256').update(data).digest('hex').slice(0, 32),
      title,
      authors,
      language: said(kid(about, 'lang')),
      description: said(kid(about, 'annotation')),
      publisher: said(kid(published, 'publisher')),
      isbn: said(kid(published, 'isbn'))?.replace(/[^0-9Xx]/g, '') || undefined,
      date: year && /^\d{4}$/.test(year) ? year : undefined,
      modified: statSync(file).mtime,
      images,
      cover
    },
    stretches
  )
}
