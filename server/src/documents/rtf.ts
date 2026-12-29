import { esc } from './markup.js'
import { dressed, joined } from './office.js'
import type { Source } from './text.js'

interface State {
  b?: boolean
  i?: boolean
  u?: boolean
  s?: boolean
  sub?: boolean
  sup?: boolean
  hidden?: boolean
  /** Where text goes: the page, nowhere, or one of the document's properties. */
  to: 'page' | 'skip' | 'fonts' | 'title' | 'author'
  /** How many plain characters follow a \u for programs that can't show it. */
  uc: number
  font?: number
  note?: boolean
}

const CHARSETS: Record<number, string> = { 77: 'macintosh', 128: 'shift_jis', 129: 'euc-kr', 134: 'gbk', 136: 'big5', 161: 'windows-1253', 162: 'windows-1254', 163: 'windows-1258', 177: 'windows-1255', 178: 'windows-1256', 186: 'windows-1257', 204: 'windows-1251', 222: 'windows-874', 238: 'windows-1250' }
const CODEPAGES: Record<number, string> = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 10000: 'macintosh', 65001: 'utf-8', 866: 'ibm866' }
const SYMBOLS: Record<string, string> = { emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•', tab: ' ', cell: ' ', emspace: '\u2003', enspace: '\u2002' }
const SKIPPED = new Set(['colortbl', 'stylesheet', 'pict', 'object', 'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf', 'fldinst', 'listtable', 'listoverridetable', 'revtbl', 'rsidtbl', 'generator', 'themedata', 'datastore', 'latentstyles', 'xe', 'tc', 'bkmkstart', 'bkmkend', 'annotation', 'atnid', 'atnauthor', 'nonshppict', 'filetbl'])

/** Rich Text: one stream of commands and text, read from front to back. */
export function fromRtf(data: Uint8Array): Source {
  const src = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1')
  if (!src.startsWith('{\\rtf')) throw new Error('it is not a Rich Text file')
  const TOKEN = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|[\r\n]+|[^\\{}\r\n]+/giy
  const out: string[] = []
  const said = { title: '', author: '' }
  const fonts = new Map<number, string>()
  const stack: State[] = []
  let page = 'windows-1252'
  let st: State = { to: 'page', uc: 1 }
  let line = ''
  let level = 0
  let bytes: number[] = []
  let ignore = 0

  const put = (text: string) => {
    if (st.to === 'title' || st.to === 'author') said[st.to] += text
    else if (st.to === 'page' && !st.hidden) line += dressed(esc(text), st)
  }
  const flush = () => {
    if (!bytes.length) return
    const data = Uint8Array.from(bytes)
    bytes = []
    put(new TextDecoder((st.font !== undefined && fonts.get(st.font)) || page).decode(data))
  }
  const endLine = () => {
    out.push(level ? `<h${level}>${joined(line)}</h${level}>` : `<p>${joined(line)}</p>`)
    line = ''
  }

  for (let m = TOKEN.exec(src); m; m = TOKEN.exec(src)) {
    const [whole, word, num, hex, sign, brace] = m
    if (hex) {
      if (ignore) ignore--
      else bytes.push(parseInt(hex, 16))
      continue
    }
    flush()
    const n = num === undefined ? undefined : Number(num)
    const on = n !== 0
    if (brace === '{') stack.push({ ...st })
    else if (brace === '}') {
      const before = stack.pop()
      if (before && st.note && !before.note) line += ']'
      if (before) st = before
      ignore = 0
    } else if (sign) {
      if (sign === '*') st.to = 'skip'
      else if (sign === '~') put('\u00a0')
      else if (sign === '_') put('‑')
      else if ('\\{}'.includes(sign)) put(sign)
      else if (/[\r\n]/.test(sign) && st.to === 'page') endLine()
    } else if (word) {
      if (word === 'bin') TOKEN.lastIndex += Math.max(0, n ?? 0)
      else if (word === 'u' && n !== undefined) {
        put(String.fromCharCode(n < 0 ? n + 65536 : n))
        ignore = st.uc
      } else if (word === 'uc') st.uc = n ?? 1
      else if (word === 'ansicpg' && n) page = CODEPAGES[n] ?? (n >= 1250 && n <= 1258 ? `windows-${n}` : n === 874 ? 'windows-874' : page)
      else if (word === 'mac') page = 'macintosh'
      else if (word === 'fonttbl') st.to = 'fonts'
      else if (word === 'f') st.font = n
      else if (word === 'fcharset' && st.to === 'fonts' && st.font !== undefined && CHARSETS[n ?? 0]) fonts.set(st.font, CHARSETS[n ?? 0])
      else if (word === 'info') st.to = 'skip'
      else if ((word === 'title' || word === 'author') && st.to === 'skip') st.to = word
      else if (SKIPPED.has(word)) st.to = 'skip'
      else if (st.to !== 'page') continue
      else if (word === 'footnote') {
        st.note = true
        line += ' ['
      } else if (word === 'par' || word === 'sect' || word === 'row') st.note ? (line += ' ') : endLine() // eslint-disable-line @typescript-eslint/no-unused-expressions
      else if (word === 'line') line += '<br/>'
      else if (word === 'pard') level = 0
      else if (word === 'outlinelevel') level = n !== undefined && n < 6 ? n + 1 : 0
      else if (word === 'plain') st = { to: st.to, uc: st.uc, note: st.note }
      else if (word === 'b' || word === 'i') st[word] = on
      else if (word === 'ul') st.u = on
      else if (word === 'ulnone') st.u = false
      else if (word === 'strike') st.s = on
      else if (word === 'super' || word === 'sub') {
        st.sup = word === 'super' && on
        st.sub = word === 'sub' && on
      } else if (word === 'nosupersub') st.sup = st.sub = false
      else if (word === 'v') st.hidden = on
      else if (SYMBOLS[word]) put(SYMBOLS[word])
    } else if (!/^[\r\n]/.test(whole)) {
      const cut = Math.min(ignore, whole.length)
      ignore -= cut
      // Text outside ASCII is in the file's own code page too.
      if (whole.length > cut) bytes.push(...Buffer.from(whole.slice(cut), 'latin1'))
    }
  }
  flush()
  if (line.trim()) endLine()
  return { html: out.join('\n'), title: said.title.trim() || undefined, author: said.author.trim() || undefined }
}
