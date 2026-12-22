import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { offload } from '../jobs/offload.js'
import { sha256 } from './devices.js'

/**
 * EPUB to KEPUB. A Kobo reads KEPUBs with its faster engine, which also tracks reading
 * position, statistics and highlights by sentence. The conversion wraps each sentence of
 * every content document in <span class="koboSpan" id="kobo.P.S"> (P counts paragraphs,
 * S sentences within one) and wraps the body in the book-columns and book-inner divs the
 * engine lays out pages with. Nothing else in the book changes.
 */

const SKIP_INSIDE = new Set(['script', 'style', 'svg', 'math', 'pre', 'code', 'title', 'head', 'textarea', 'select', 'option'])
const BLOCKS = new Set([
  'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'dt', 'dd', 'td', 'th', 'caption', 'blockquote',
  'section', 'article', 'aside', 'header', 'footer', 'figure', 'figcaption', 'table', 'tr', 'ul', 'ol', 'dl', 'body', 'br', 'hr', 'nav', 'address'
])

// One sentence: text up to and including end punctuation, any closing quotes or brackets after
// it, and the spaces that follow. Whatever is left at the end is a sentence too.
const SENTENCE = /[^.!?…。！？]+(?:[.!?…。！？]+["'’”»)\]]*\s*|$)|[.!?…。！？]+["'’”»)\]]*\s*/g

export function splitSentences(text: string): string[] {
  const parts = text.match(SENTENCE) ?? [text]
  return parts.filter((p) => p.length)
}

interface Token {
  type: 'tag' | 'text' | 'other'
  raw: string
  name?: string
  closing?: boolean
  selfClosing?: boolean
}

function tokenize(src: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt === -1) {
      out.push({ type: 'text', raw: src.slice(i) })
      break
    }
    if (lt > i) out.push({ type: 'text', raw: src.slice(i, lt) })
    let end: number
    if (src.startsWith('<!--', lt)) end = src.indexOf('-->', lt) + 3
    else if (src.startsWith('<![CDATA[', lt)) end = src.indexOf(']]>', lt) + 3
    else if (src.startsWith('<?', lt)) end = src.indexOf('?>', lt) + 2
    else {
      // A tag ends at the first '>' outside quotes.
      let j = lt + 1
      let quote = ''
      for (; j < src.length; j++) {
        const c = src[j]
        if (quote) {
          if (c === quote) quote = ''
        } else if (c === '"' || c === "'") quote = c
        else if (c === '>') break
      }
      end = j + 1
    }
    if (end <= lt) end = src.length
    const raw = src.slice(lt, end)
    const m = /^<(\/?)([A-Za-z][\w:.-]*)/.exec(raw)
    if (m && !raw.startsWith('<!')) {
      out.push({ type: 'tag', raw, name: m[2].toLowerCase().replace(/^.*:/, ''), closing: m[1] === '/', selfClosing: /\/\s*>$/.test(raw) })
    } else out.push({ type: 'other', raw })
    i = end
  }
  return out
}

/** Adds Kobo sentence spans and the page wrappers to one XHTML document. */
export function kepubifyHtml(src: string): string {
  if (src.includes('koboSpan')) return src
  const tokens = tokenize(src)
  const out: string[] = []
  let inBody = false
  let skipDepth = 0
  const skipStack: string[] = []
  let para = 0
  let seg = 0
  let newBlock = true

  const span = (inner: string) => {
    if (newBlock) {
      para++
      seg = 0
      newBlock = false
    }
    seg++
    return `<span class="koboSpan" id="kobo.${para}.${seg}">${inner}</span>`
  }

  for (const t of tokens) {
    if (t.type === 'tag' && t.name === 'body') {
      if (!t.closing) {
        inBody = true
        out.push(t.raw, '<div id="book-columns"><div id="book-inner">')
      } else {
        inBody = false
        out.push('</div></div>', t.raw)
      }
      continue
    }
    if (!inBody) {
      out.push(t.raw)
      continue
    }
    if (t.type === 'tag') {
      const name = t.name!
      if (SKIP_INSIDE.has(name) && !t.selfClosing) {
        if (!t.closing) {
          skipDepth++
          skipStack.push(name)
        } else if (skipStack.length && skipStack[skipStack.length - 1] === name) {
          skipDepth--
          skipStack.pop()
        }
        out.push(t.raw)
        continue
      }
      if (BLOCKS.has(name)) newBlock = true
      if (name === 'img' && !skipDepth) {
        out.push(span(t.raw))
        continue
      }
      out.push(t.raw)
      continue
    }
    if (t.type === 'text' && !skipDepth && t.raw.trim()) {
      // Leading and trailing white space stays outside the spans, as in the source.
      const lead = /^\s*/.exec(t.raw)![0]
      const trail = /\s*$/.exec(t.raw.slice(lead.length))![0]
      const body = t.raw.slice(lead.length, t.raw.length - trail.length)
      out.push(lead, ...splitSentences(body).map((s) => span(s)), trail)
      continue
    }
    out.push(t.raw)
  }
  return out.join('')
}

const KOBO_STYLE = 'div#book-inner { margin-top: 0; margin-bottom: 0; }'

function addStyle(html: string): string {
  if (html.includes('div#book-inner')) return html
  return html.replace(/<\/head\s*>/i, `<style type="text/css">${KOBO_STYLE}</style></head>`)
}

/** The same, from a file. Unpacks and repacks the whole book, so it is run on the helper thread (see offload). */
export function kepubFromFile(epubPath: string): Uint8Array {
  return epubToKepub(new Uint8Array(readFileSync(epubPath)))
}

/** Converts EPUB bytes to KEPUB bytes. */
export function epubToKepub(epub: Uint8Array): Uint8Array {
  const files = unzipSync(epub)
  const container = files['META-INF/container.xml']
  if (!container) throw new Error('Not an EPUB: META-INF/container.xml is missing')
  const opfPath = /full-path\s*=\s*"([^"]+)"/.exec(strFromU8(container))?.[1]
  if (!opfPath || !files[opfPath]) throw new Error('Not an EPUB: the package document is missing')
  const opf = strFromU8(files[opfPath])
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''

  const content = new Set<string>()
  for (const item of opf.match(/<(?:\w+:)?item\b[^>]*>/g) ?? []) {
    const type = /media-type\s*=\s*"([^"]+)"/.exec(item)?.[1]
    const href = /href\s*=\s*"([^"]+)"/.exec(item)?.[1]
    const props = /properties\s*=\s*"([^"]+)"/.exec(item)?.[1] ?? ''
    // The navigation document is read by the reader itself, not laid out as pages.
    if (type === 'application/xhtml+xml' && href && !props.split(/\s+/).includes('nav')) {
      content.add(path.posix.normalize(opfDir + decodeURIComponent(href.split('#')[0])))
    }
  }

  const out: Zippable = {}
  // The mimetype entry must come first and be stored uncompressed.
  out.mimetype = [files.mimetype ?? strToU8('application/epub+zip'), { level: 0 }]
  for (const [name, data] of Object.entries(files)) {
    if (name === 'mimetype' || name.endsWith('/')) continue
    if (content.has(name)) {
      out[name] = [strToU8(addStyle(kepubifyHtml(strFromU8(data)))), { level: 6 }]
    } else out[name] = [data, { level: /\.(jpe?g|png|gif|webp|woff2?|mp3|mp4|m4a)$/i.test(name) ? 0 : 6 }]
  }
  return zipSync(out)
}

export function cacheDir(): string {
  return process.env.CACHE_DIR ?? path.join(os.tmpdir(), 'biblionox-cache')
}

/**
 * The KEPUB for an EPUB file, converted once and then served from the cache until the
 * source file changes.
 */
const converting = new Map<string, Promise<string>>()

export async function kepubFor(epubPath: string): Promise<string> {
  const info = await stat(epubPath)
  const key = sha256(`${epubPath}\0${info.size}\0${info.mtimeMs}`)
  const dir = path.join(cacheDir(), 'kepub')
  const target = path.join(dir, `${key}.kepub.epub`)
  try {
    await stat(target)
    return target
  } catch {
    // Not converted yet.
  }
  // Two downloads of the same book at once (a Kobo retrying, say) share one conversion. Before,
  // both wrote the same temporary file and the second move failed with the file already gone.
  let job = converting.get(target)
  if (!job) {
    job = (async () => {
      await mkdir(dir, { recursive: true })
      // On a big EPUB this takes seconds; done in place it held up every other request.
      const bytes = await offload<Uint8Array>('sync/kepub', 'kepubFromFile', [epubPath])
      const tmp = `${target}.${randomUUID()}.tmp`
      await writeFile(tmp, bytes)
      await rename(tmp, target)
      return target
    })().finally(() => converting.delete(target))
    converting.set(target, job)
  }
  return job
}
