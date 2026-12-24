/**
 * A small reader for the XHTML inside an EPUB. It keeps exactly what positions are counted in:
 * the elements in order and every run of text between two pieces of markup, with entities
 * turned into the characters they stand for. Nothing else about the page is kept.
 */

export interface El {
  name: string
  attrs: Record<string, string>
  kids: Node[]
  parent: El | null
}

export interface Txt {
  text: string
  parent: El
}

export type Node = El | Txt

export const isEl = (n: Node | null | undefined): n is El => !!n && 'kids' in n
export const isTxt = (n: Node | null | undefined): n is Txt => !!n && 'text' in n

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }

/** Entities become one character each. Which character only matters for the ones above; the rest are counted, not read. */
function decode(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return XML_ENTITIES[e] ?? '\ufffd'
  })
}

const ATTR = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

/** Reads a document and returns its root element, or null when it has none. Lenient: a stray closing tag is skipped. */
export function parseXhtml(source: string): El | null {
  // XML reads every kind of line ending as one line feed.
  const s = source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
  const top: El = { name: '#document', attrs: {}, kids: [], parent: null }
  let at = top
  let i = 0
  const text = (raw: string, literal = false) => {
    if (raw && at !== top) at.kids.push({ text: literal ? raw : decode(raw), parent: at })
  }
  while (i < s.length) {
    const lt = s.indexOf('<', i)
    if (lt < 0) {
      text(s.slice(i))
      break
    }
    if (lt > i) text(s.slice(i, lt))
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4)
      i = end < 0 ? s.length : end + 3
    } else if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9)
      text(s.slice(lt + 9, end < 0 ? s.length : end), true)
      i = end < 0 ? s.length : end + 3
    } else if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2)
      i = end < 0 ? s.length : end + 2
    } else if (s.startsWith('<!', lt)) {
      // A doctype, which may carry a bracketed list of its own declarations.
      const open = s.indexOf('[', lt)
      const close = s.indexOf('>', lt)
      const end = open > 0 && open < close ? s.indexOf('>', Math.max(close, s.indexOf(']', open))) : close
      i = end < 0 ? s.length : end + 1
    } else {
      // A tag ends at the first ">" that is outside a quoted attribute value.
      let end = lt + 1
      let quote = ''
      for (; end < s.length; end++) {
        const c = s[end]
        if (quote) {
          if (c === quote) quote = ''
        } else if (c === '"' || c === "'") quote = c
        else if (c === '>') break
      }
      const tag = s.slice(lt + 1, end)
      i = end + 1
      if (tag[0] === '/') {
        const name = localName(tag.slice(1).trim())
        let up: El | null = at
        while (up && up !== top && up.name !== name) up = up.parent
        if (up && up !== top) at = up.parent ?? top
      } else {
        const selfClosing = tag.endsWith('/')
        const body = selfClosing ? tag.slice(0, -1) : tag
        const nameEnd = body.search(/[\s/]/)
        const name = localName(nameEnd < 0 ? body : body.slice(0, nameEnd))
        if (!name) continue
        const attrs: Record<string, string> = {}
        if (nameEnd >= 0) for (const m of body.slice(nameEnd).matchAll(ATTR)) attrs[m[1]] = decode(m[2] ?? m[3] ?? '')
        const el: El = { name, attrs, kids: [], parent: at === top ? null : at }
        at.kids.push(el)
        if (!selfClosing) at = el
      }
    }
  }
  return top.kids.find(isEl) ?? null
}

/** "svg:rect" is counted as "rect". */
const localName = (n: string) => n.slice(n.indexOf(':') + 1)

export const elementsOf = (el: El) => el.kids.filter(isEl)

/** The first run of text at or under a node, in reading order. */
export function firstText(n: Node): Txt | null {
  if (isTxt(n)) return n
  for (const k of n.kids) {
    const t = firstText(k)
    if (t) return t
  }
  return null
}
