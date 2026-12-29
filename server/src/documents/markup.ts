/**
 * Turns any HTML into the small, well-formed part of it a book needs: reading apps refuse a page
 * with a tag left open, and nothing in a document may run or load from elsewhere.
 */

// Characters XML can't hold at all: most control characters, and halves of surrogate pairs.
const UNFIT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Surrogate}/gu // eslint-disable-line no-control-regex

export const esc = (s: string) => s.replace(UNFIT, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', shy: '\u00ad', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bdquo: '„', sbquo: '‚',
  laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', copy: '©', reg: '®', trade: '™', deg: '°', middot: '·', bull: '•', sect: '§', para: '¶', dagger: '†', Dagger: '‡', euro: '€', pound: '£', yen: '¥', cent: '¢',
  iexcl: '¡', iquest: '¿', times: '×', divide: '÷', plusmn: '±', minus: '−', frac12: '½', frac14: '¼', frac34: '¾', ordf: 'ª', ordm: 'º', szlig: 'ß', aelig: 'æ', AElig: 'Æ', oelig: 'œ', OElig: 'Œ',
  oslash: 'ø', Oslash: 'Ø', aring: 'å', Aring: 'Å', eth: 'ð', ETH: 'Ð', thorn: 'þ', THORN: 'Þ', larr: '←', rarr: '→', prime: '′', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', zwnj: '\u200c', zwj: '\u200d'
}
const ACCENTS: Record<string, string> = { grave: '\u0300', acute: '\u0301', circ: '\u0302', tilde: '\u0303', uml: '\u0308', caron: '\u030c', cedil: '\u0327' }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]\w{1,9});/gi, (whole, e: string) => {
    if (e[0] === '#') {
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    }
    const accent = ACCENTS[e.slice(1)]
    return NAMED[e] ?? (accent ? (e[0] + accent).normalize('NFC') : whole)
  })
}

const BLOCK = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'table', 'dl', 'hr', 'figure'])
const INSIDE = new Set(['li', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'caption', 'dt', 'dd', 'figcaption'])
const INLINE = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'del', 'sub', 'sup', 'code', 'a', 'small', 'q', 'cite', 'br', 'img'])
const ALONE = new Set(['br', 'hr', 'img'])
/** Dropped with everything in them. */
const DROPPED = new Set(['script', 'style', 'title', 'noscript', 'template', 'iframe', 'object', 'svg', 'math', 'textarea', 'select', 'button', 'audio', 'video', 'canvas'])
/** These only group other blocks. They are left out, but the text on either side stays apart. */
const GROUPS = new Set(['div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'body', 'html', 'center', 'address', 'form', 'fieldset'])
/** A new one of these ends an open one, as far up as the element that holds them. */
const ENDS: Record<string, { ends: string[]; within: string[] }> = {
  li: { ends: ['li'], within: ['ul', 'ol'] },
  dt: { ends: ['dt', 'dd'], within: ['dl'] },
  dd: { ends: ['dt', 'dd'], within: ['dl'] },
  td: { ends: ['td', 'th'], within: ['tr'] },
  th: { ends: ['td', 'th'], within: ['tr'] },
  tr: { ends: ['tr'], within: ['table', 'thead', 'tbody', 'tfoot'] }
}
const DEEPEST = 60

function attribute(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag)
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3]) : null
}

/**
 * `images` names the pictures the book holds; any other picture is left out. With `links`, links
 * to places in the same text ("#name") stay, and the places they lead to are kept as marks.
 */
export function cleanHtml(html: string, images: ReadonlySet<string> = new Set(), links = false): string {
  const out: string[] = []
  const open: string[] = []
  // Names met since the last text; they are put down just before the next, where a mark is allowed.
  let marks: string[] = []
  const setMarks = () => {
    for (const m of marks) out.push(`<span id="${esc(m)}"></span>`)
    marks = []
  }
  const closeTo = (depth: number) => {
    while (open.length > depth) out.push(`</${open.pop()}>`)
  }
  /** Ends an open paragraph or heading, and the emphasis inside it. */
  const endText = () => {
    const at = open.findLastIndex((n) => n === 'p' || /^h\d$/.test(n))
    if (at >= 0) closeTo(at)
  }
  const start = (name: string, attrs = '') => {
    if (open.length >= DEEPEST) return
    out.push(`<${name}${attrs}>`)
    open.push(name)
  }
  const noteMark = (tag: string) => {
    const id = links && (attribute(tag, 'id') ?? attribute(tag, 'name'))
    if (id && !marks.includes(id)) marks.push(id)
  }
  const lower = html.toLowerCase()
  let at = 0
  while (at < html.length) {
    const lt = html.indexOf('<', at)
    const text = html.slice(at, lt < 0 ? undefined : lt)
    if (text) {
      if (!open.length && text.trim()) start('p')
      if (open.length) {
        if (text.trim()) setMarks()
        out.push(esc(decodeEntities(text)))
      }
    }
    if (lt < 0) break
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      at = end < 0 ? html.length : end + 3
      continue
    }
    const head = /^<(\/?)([a-z][a-z0-9]*)/i.exec(html.slice(lt, lt + 24))
    const gt = html.indexOf('>', lt)
    if (!head && !/^<[!?/]/.test(html.slice(lt, lt + 2))) {
      // A "less than" that starts no tag.
      if (!open.length) start('p')
      out.push('&lt;')
      at = lt + 1
      continue
    }
    if (gt < 0) break
    at = gt + 1
    if (!head) continue
    const name = head[2].toLowerCase()
    const closing = !!head[1]
    if (DROPPED.has(name)) {
      const end = closing || html[gt - 1] === '/' ? -1 : lower.indexOf(`</${name}`, at)
      if (end >= 0) at = Math.max(at, (html.indexOf('>', end) + 1) || html.length)
      else if (!closing && name === 'script') break
      continue
    }
    if (GROUPS.has(name)) {
      endText()
      if (!closing) noteMark(html.slice(lt, gt + 1))
      continue
    }
    if (!closing && name === 'span') noteMark(html.slice(lt, gt + 1))
    if (!BLOCK.has(name) && !INSIDE.has(name) && !INLINE.has(name)) continue
    if (closing) {
      const i = open.lastIndexOf(name)
      // Emphasis closed late, after its paragraph ended, must not close what came after.
      if (i >= 0 && !(INLINE.has(name) && open.slice(i).some((n) => BLOCK.has(n)))) closeTo(i)
      continue
    }
    const tag = html.slice(lt, gt + 1)
    if (BLOCK.has(name)) endText()
    noteMark(tag)
    const rule = ENDS[name]
    if (rule) {
      const holder = open.findLastIndex((n) => rule.within.includes(n))
      // A list item or table cell with nothing to hold it is plain text.
      if (holder < 0) {
        endText()
        continue
      }
      const i = open.findIndex((n, k) => k > holder && rule.ends.includes(n))
      if (i >= 0) closeTo(i)
    } else if (INSIDE.has(name) && !open.some((n) => n === 'table' || n === 'figure')) continue
    if (INLINE.has(name) && !open.length && name !== 'br') start('p')
    if (name === 'img') {
      const src = attribute(tag, 'src')
      if (src && images.has(src)) setMarks()
      if (src && images.has(src)) out.push(`<img src="${esc(src)}" alt="${esc(attribute(tag, 'alt') ?? '')}"/>`)
    } else if (ALONE.has(name)) {
      if (name === 'hr' || open.length) out.push(`<${name}/>`)
    } else if (name === 'a') {
      const href = attribute(tag, 'href')?.trim() ?? ''
      if (/^(https?:\/\/|mailto:)/i.test(href) || (links && /^#./.test(href))) start('a', ` href="${esc(href)}"`)
    } else start(name)
  }
  if (marks.length && open.length) setMarks()
  closeTo(0)
  return out.join('')
}

/** The top-level elements of cleaned HTML, without empty paragraphs. */
export function blocksOf(clean: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (const m of clean.matchAll(/<(\/?)([a-z0-9]+)[^>]*?(\/?)>/g)) {
    if (m[3]) {
      if (depth) continue
    } else {
      depth += m[1] ? -1 : 1
      if (depth) continue
    }
    const block = clean.slice(from, m.index + m[0].length).trim()
    from = m.index + m[0].length
    if (!/^<(p|h\d|b|i)>(\s|<br\/>|<\/?[a-z]+>)*$/.test(block)) out.push(block)
  }
  return out
}

export const plainText = (clean: string) => decodeEntities(clean.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
