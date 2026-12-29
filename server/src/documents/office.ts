import { XMLParser } from 'fast-xml-parser'
import { strFromU8, unzipSync } from 'fflate'
import { decodeEntities, esc } from './markup.js'
import type { Source } from './text.js'

/** A document unpacks to at most this much, whatever its zip claims. */
const MOST = 300 * 1024 * 1024

type Attrs = Record<string, string>
interface Node {
  name: string
  attrs: Attrs
  children: Node[]
  text: string
}

type Raw = Record<string, unknown> & { ':@'?: Attrs }
const node = (raw: Raw): Node => {
  const name = Object.keys(raw).find((k) => k !== ':@') ?? ''
  if (name === '#text') return { name, attrs: {}, children: [], text: decodeEntities(String(raw[name])) }
  return { name, attrs: raw[':@'] ?? {}, children: (raw[name] as Raw[]).map(node), text: '' }
}

/** Reads XML keeping the order of what is in it. Names lose their prefixes. */
function parse(xml: Uint8Array | undefined): Node {
  const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, trimValues: false, processEntities: false })
  return { name: '', attrs: {}, text: '', children: xml ? (parser.parse(strFromU8(xml)) as Raw[]).map(node) : [] }
}

function find(n: Node, name: string): Node | undefined {
  for (const c of n.children) {
    const hit = c.name === name ? c : find(c, name)
    if (hit) return hit
  }
}
function all(n: Node, name: string, out: Node[] = []): Node[] {
  for (const c of n.children) {
    if (c.name === name) out.push(c)
    all(c, name, out)
  }
  return out
}
const child = (n: Node | undefined, name: string) => n?.children.find((c) => c.name === name)
const textOf = (n: Node | undefined): string => (n ? n.text + n.children.map(textOf).join('') : '')

function unpack(data: Uint8Array): Record<string, Uint8Array> {
  let total = 0
  return unzipSync(data, {
    filter: (f) => {
      total += f.originalSize
      if (total > MOST) throw new Error('it is too big')
      return /\.(xml|rels|png|jpe?g|gif|webp)$/i.test(f.name)
    }
  })
}

/** Pictures as they are met, named in order. */
function pictures(files: Record<string, Uint8Array>) {
  const images = new Map<string, Uint8Array>()
  const names = new Map<string, string>()
  const add = (path: string): string => {
    const data = files[path]
    const ext = /\.(png|jpe?g|gif|webp)$/i.exec(path)?.[1].toLowerCase()
    if (!data || !ext) return ''
    let name = names.get(path)
    if (!name) {
      name = `images/${images.size + 1}.${ext === 'jpeg' ? 'jpg' : ext}`
      names.set(path, name)
      images.set(name, data)
    }
    return `<img src="${name}"/>`
  }
  return { images, add }
}

interface Look {
  b?: boolean
  i?: boolean
  u?: boolean
  s?: boolean
  sub?: boolean
  sup?: boolean
}
export function dressed(html: string, look: Look): string {
  if (!html) return ''
  return (['sup', 'sub', 's', 'u', 'i', 'b'] as const).reduce((h, tag) => (look[tag] ? `<${tag}>${h}</${tag}>` : h), html)
}
/** Editors split one bold sentence into many pieces; joined again, it reads as it was written. */
export const joined = (html: string) => {
  let out = html
  for (let i = 0; i < 4; i++) out = out.replace(/<\/(b|i|u|s)><\1>/g, '')
  return out
}

/** The title and writer an office file names in its properties. */
export function officeDetails(core: Uint8Array | undefined): { title?: string; author?: string } {
  const doc = parse(core)
  const said = (name: string) => textOf(find(doc, name)).trim() || undefined
  return { title: said('title'), author: said('creator') ?? said('initial-creator') }
}

/** Runs of list items become lists. */
function listed(blocks: { html: string; list?: 'ul' | 'ol' }[]): string {
  const out: string[] = []
  let open: string | undefined
  for (const b of blocks) {
    if (b.list !== open) {
      if (open) out.push(`</${open}>`)
      if (b.list) out.push(`<${b.list}>`)
      open = b.list
    }
    out.push(b.html)
  }
  if (open) out.push(`</${open}>`)
  return out.join('\n')
}

export function fromDocx(data: Uint8Array): Source {
  const files = unpack(data)
  if (!files['word/document.xml']) throw new Error('it is not a Word document')
  const { images, add } = pictures(files)
  const rels = new Map(all(parse(files['word/_rels/document.xml.rels']), 'Relationship').map((r) => [r.attrs.Id, r.attrs]))
  const levels = new Map<string, number>()
  for (const s of all(parse(files['word/styles.xml']), 'style')) {
    const name = (child(s, 'name')?.attrs.val ?? '').toLowerCase()
    const level = /^heading (\d)$/.exec(name)?.[1] ?? (name === 'title' ? '1' : null)
    if (level) levels.set(s.attrs.styleId, Math.min(6, Number(level)))
  }
  const numbering = parse(files['word/numbering.xml'])
  const formats = new Map(all(numbering, 'abstractNum').map((a) => [a.attrs.abstractNumId, find(a, 'numFmt')?.attrs.val]))
  const ordered = new Set(all(numbering, 'num').filter((n) => !['bullet', 'none', undefined].includes(formats.get(child(n, 'abstractNumId')?.attrs.val ?? ''))).map((n) => n.attrs.numId))
  const notes: { kind: string; id: string }[] = []
  const on = (n: Node | undefined) => !!n && !['0', 'false', 'off', 'none'].includes(n.attrs.val ?? '')

  const inline = (n: Node): string => {
    switch (n.name) {
      case 't':
        return esc(textOf(n))
      case 'tab':
        return ' '
      case 'br':
      case 'cr':
        return n.attrs.type === 'page' || n.attrs.type === 'column' ? '' : '<br/>'
      case 'noBreakHyphen':
        return '‑'
      case 'r': {
        const p = child(n, 'rPr')
        if (on(child(p, 'vanish'))) return ''
        const place = child(p, 'vertAlign')?.attrs.val
        return dressed(n.children.map(inline).join(''), { b: on(child(p, 'b')), i: on(child(p, 'i')), u: on(child(p, 'u')), s: on(child(p, 'strike')), sub: place === 'subscript', sup: place === 'superscript' })
      }
      case 'hyperlink': {
        const to = rels.get(n.attrs.id)
        const inside = n.children.map(inline).join('')
        return to?.TargetMode === 'External' ? `<a href="${esc(decodeEntities(to.Target))}">${inside}</a>` : inside
      }
      case 'blip':
      case 'imagedata': {
        const target = rels.get(n.attrs.embed ?? n.attrs.id)?.Target
        return target ? add(target.startsWith('/') ? target.slice(1) : `word/${target.replace(/^\.\//, '')}`) : ''
      }
      case 'footnoteReference':
      case 'endnoteReference':
        return `<sup>${notes.push({ kind: n.name.replace('Reference', ''), id: n.attrs.id })}</sup>`
      case 'AlternateContent':
        return (child(n, 'Choice') ?? child(n, 'Fallback'))?.children.map(inline).join('') ?? ''
      case 'p':
        // Text boxes hold whole paragraphs inside a line.
        return `${n.children.map(inline).join('')} `
      case 'del':
      case 'moveFrom':
      case 'instrText':
      case 'delText':
      case 'pPr':
      case 'rPr':
      case '#text':
        return ''
      default:
        return n.children.map(inline).join('')
    }
  }
  const blocks = (nodes: Node[]): string =>
    listed(
      nodes.flatMap((n): { html: string; list?: 'ul' | 'ol' }[] => {
        if (n.name === 'p') {
          const props = child(n, 'pPr')
          const outline = child(props, 'outlineLvl')?.attrs.val
          const level = outline && Number(outline) < 6 ? Number(outline) + 1 : levels.get(child(props, 'pStyle')?.attrs.val ?? '')
          const html = joined(n.children.map(inline).join(''))
          const number = child(child(props, 'numPr'), 'numId')?.attrs.val
          if (level) return [{ html: `<h${level}>${html}</h${level}>` }]
          return number && number !== '0' ? [{ html: `<li>${html}</li>`, list: ordered.has(number) ? 'ol' : 'ul' }] : [{ html: `<p>${html}</p>` }]
        }
        if (n.name === 'tbl') {
          const rows = n.children.filter((r) => r.name === 'tr').map((r) => `<tr>${r.children.filter((c) => c.name === 'tc').map((c) => `<td>${blocks(c.children)}</td>`).join('')}</tr>`)
          return [{ html: `<table>${rows.join('')}</table>` }]
        }
        if (n.name === 'sdt') return [{ html: blocks(child(n, 'sdtContent')?.children ?? []) }]
        return n.name === 'ins' || n.name === 'customXml' ? [{ html: blocks(n.children) }] : []
      })
    )
  let html = blocks(find(parse(files['word/document.xml']), 'body')?.children ?? [])
  if (notes.length) {
    const from = { footnote: all(parse(files['word/footnotes.xml']), 'footnote'), endnote: all(parse(files['word/endnotes.xml']), 'endnote') }
    // A note may hold a note's own mark, never another note, so the list doesn't grow while it is read.
    html += `\n<hr/>\n${notes.slice().map((n, i) => `<p><sup>${i + 1}</sup> ${from[n.kind as keyof typeof from].find((f) => f.attrs.id === n.id)?.children.map(inline).join('') ?? ''}</p>`).join('\n')}`
  }
  return { html, images, ...officeDetails(files['docProps/core.xml']) }
}

export function fromOdt(data: Uint8Array): Source {
  const files = unpack(data)
  if (!files['content.xml']) throw new Error('it is not an OpenDocument text')
  const { images, add } = pictures(files)
  const doc = parse(files['content.xml'])
  const looks = new Map<string, Look>()
  for (const s of all(doc, 'style')) {
    const t = child(s, 'text-properties')?.attrs
    if (!t) continue
    const place = t['text-position'] ?? ''
    looks.set(s.attrs.name, { b: t['font-weight'] === 'bold', i: t['font-style'] === 'italic', u: !['none', undefined].includes(t['text-underline-style']), s: !['none', undefined].includes(t['text-line-through-style']), sup: place.startsWith('super'), sub: place.startsWith('sub') })
  }
  const notes: string[] = []
  const lookOf = (n: Node) => looks.get(n.attrs['style-name']) ?? {}
  const inline = (n: Node): string => {
    switch (n.name) {
      case '#text':
        return esc(n.text.replace(/\s+/g, ' '))
      case 's':
        return '\u00a0'.repeat(Math.min(40, Number(n.attrs.c) || 1))
      case 'tab':
        return ' '
      case 'line-break':
        return '<br/>'
      case 'span':
        return dressed(n.children.map(inline).join(''), lookOf(n))
      case 'a':
        return `<a href="${esc(decodeEntities(n.attrs.href ?? ''))}">${n.children.map(inline).join('')}</a>`
      case 'image':
        return add((n.attrs.href ?? '').replace(/^\.\//, ''))
      case 'note': {
        const at = notes.push('')
        notes[at - 1] = child(n, 'note-body')?.children.map(inline).join(' ') ?? ''
        return `<sup>${at}</sup>`
      }
      case 'annotation':
      case 'tracked-changes':
      case 'desc':
      case 'title':
        return ''
      default:
        return n.children.map(inline).join('')
    }
  }
  const block = (n: Node): string => {
    switch (n.name) {
      case 'h': {
        const level = Math.min(6, Math.max(1, Number(n.attrs['outline-level']) || 1))
        return `<h${level}>${joined(n.children.map(inline).join(''))}</h${level}>`
      }
      case 'p':
        return `<p>${dressed(joined(n.children.map(inline).join('')), lookOf(n))}</p>`
      case 'list':
        return `<ul>${n.children.filter((c) => c.name === 'list-item' || c.name === 'list-header').map((c) => `<li>${c.children.map(block).join('')}</li>`).join('')}</ul>`
      case 'table':
        return `<table>${all(n, 'table-row').map((r) => `<tr>${r.children.filter((c) => c.name === 'table-cell').map((c) => `<td>${c.children.map(block).join('')}</td>`).join('')}</tr>`).join('')}</table>`
      case 'section':
        return n.children.map(block).join('\n')
      case 'frame':
        return `<p>${inline(n)}</p>`
      default:
        return ''
    }
  }
  let html = (find(find(doc, 'body') ?? doc, 'text')?.children ?? []).map(block).join('\n')
  if (notes.length) html += `\n<hr/>\n${notes.map((t, i) => `<p><sup>${i + 1}</sup> ${t}</p>`).join('\n')}`
  return { html, images, ...officeDetails(files['meta.xml']) }
}
