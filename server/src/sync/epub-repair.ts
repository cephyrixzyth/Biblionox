import { readFileSync } from 'node:fs'
import path from 'node:path'
import { strToU8, unzipSync } from 'fflate'
import { zipEpub } from '../library/write-files.js'

/**
 * Mends the few things in an EPUB that make Amazon's Kindle service turn it away, or show the
 * wrong letters, though other readers open it without complaint:
 *
 * - a page that doesn't say how its letters are encoded is taken for something other than UTF-8;
 * - a contents entry that points at the id of a page's <body> stops the conversion;
 * - so does a language that is missing or isn't a language code;
 * - and a picture with no source.
 *
 * Works on a copy: the book in the library is never changed. A book with nothing to mend, or one
 * that is locked, is left as it is.
 */
export type Repair = 'encoding' | 'contents' | 'language' | 'pictures' | 'mimetype'

const PAGE = /\.x?html?$/i
const DECLARATION = /^\s*<\?xml\b[^>]*\?>\s*/i
/** Languages people write out in words, which some editing programs let through. */
const LANGUAGE_NAMES: Record<string, string> = { english: 'en', spanish: 'es', español: 'es', french: 'fr', français: 'fr', german: 'de', deutsch: 'de', italian: 'it', italiano: 'it', portuguese: 'pt', português: 'pt', dutch: 'nl', japanese: 'ja', chinese: 'zh', russian: 'ru' }
/** Scrambled fonts are the one kind of encryption an open book has. */
const FONT_SCRAMBLING = /^http:\/\/(www\.idpf\.org\/2008\/embedding|ns\.adobe\.com\/pdf\/enc#RC)$/

/** The text of a page, whatever it was saved in, and whether it was already plain UTF-8 that says so. */
function decodePage(bytes: Uint8Array): { text: string; sound: boolean } {
  const wide = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)
  const head = wide ? '' : Buffer.from(bytes.subarray(0, 200)).toString('latin1')
  const said = /^(?:\xef\xbb\xbf)?\s*<\?xml\b[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1].toLowerCase()
  const tries = wide ? [bytes[0] === 0xff ? 'utf-16le' : 'utf-16be'] : [...(said && !said.startsWith('utf-16') ? [said] : []), 'utf-8', 'windows-1252']
  for (const encoding of tries) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
      return { text, sound: encoding === 'utf-8' && said === 'utf-8' }
    } catch {
      // Not what it says it is, or an encoding nobody knows: try the next.
    }
  }
  return { text: Buffer.from(bytes).toString('utf8'), sound: false }
}

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)
  return m ? (m[1] ?? m[2]) : undefined
}

function goodLanguage(written: string, fallback: string): string {
  const code = written.trim().replace(/_/g, '-')
  if (/^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(code) && !/^(und|mul|zxx|mis)\b/i.test(code)) return code
  return LANGUAGE_NAMES[code.toLowerCase()] ?? fallback
}

const unescapePath = (p: string) => {
  try {
    return decodeURIComponent(p)
  } catch {
    return p
  }
}

/** The mended book and what was mended, or null when there was nothing to do. `language` is used when the book names none. */
export function repairEpub(bytes: Uint8Array, language = 'en'): { out: Uint8Array; repairs: Repair[] } | null {
  const entries = unzipSync(bytes)
  const read = (name: string) => (entries[name] ? decodePage(entries[name]).text : '')
  const locks = [...read('META-INF/encryption.xml').matchAll(/<(?:\w+:)?EncryptionMethod\b[^>]*>/gi)].map((m) => attr(m[0], 'Algorithm') ?? '')
  if (entries['META-INF/rights.xml'] || locks.some((a) => !FONT_SCRAMBLING.test(a))) return null

  const repairs = new Set<Repair>()
  if (Buffer.from(entries.mimetype ?? []).toString('latin1') !== 'application/epub+zip') {
    entries.mimetype = strToU8('application/epub+zip')
    repairs.add('mimetype')
  }

  const pages = new Map<string, string>()
  const bodyIds = new Map<string, string>()
  for (const [name, data] of Object.entries(entries)) {
    if (!PAGE.test(name) || name.endsWith('/')) continue
    const { text: before, sound } = decodePage(data)
    let text = before
    if (!sound) {
      text = `<?xml version="1.0" encoding="utf-8"?>\n${text.replace(/^\ufeff/, '').replace(DECLARATION, '')}`
      // A page can say it a second time in its head.
      text = text.replace(/(<meta\b[^>]*\bcharset\s*=\s*["']?)[\w.:-]+/gi, '$1utf-8')
      repairs.add('encoding')
    }
    const withPictures = text.replace(/<img\b(?:"[^"]*"|'[^']*'|[^'">])*>(?:\s*<\/img\s*>)?/gi, (tag) => (attr(tag, 'src')?.trim() ? tag : ''))
    if (withPictures !== text) {
      text = withPictures
      repairs.add('pictures')
    }
    const id = attr(/<body\b(?:"[^"]*"|'[^']*'|[^'">])*>/i.exec(text)?.[0] ?? '', 'id')
    if (id) bodyIds.set(name, id)
    if (text !== before) pages.set(name, text)
  }

  if (bodyIds.size) {
    for (const name of Object.keys(entries)) {
      if (!PAGE.test(name) && !/\.ncx$/i.test(name)) continue
      const text = pages.get(name) ?? read(name)
      const fixed = text.replace(/(\s(?:href|src)\s*=\s*)(["'])([^"'#]+)#([^"']+)\2/gi, (whole, lead: string, quote: string, file: string, id: string) => {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), unescapePath(file)))
        return bodyIds.get(target) === unescapePath(id) ? `${lead}${quote}${file}${quote}` : whole
      })
      if (fixed !== text) {
        pages.set(name, fixed)
        repairs.add('contents')
      }
    }
  }

  const opfPath = /full-path\s*=\s*["']([^"']+)["']/.exec(read('META-INF/container.xml'))?.[1]
  if (opfPath && entries[opfPath]) {
    const opf = read(opfPath)
    let seen = false
    let fixed = opf.replace(/(<((?:\w+:)?)language\b[^>]*?)(?:\/>|>([^<]*)<\/\2language\s*>)/gi, (whole, open: string, prefix: string, written: string | undefined) => {
      seen = true
      const code = goodLanguage(written ?? '', goodLanguage(language, 'en'))
      return code === (written ?? '').trim() ? whole : `${open}>${code}</${prefix}language>`
    })
    if (!seen) fixed = opf.replace(/<\/((?:\w+:)?)metadata\s*>/i, (end) => `<dc:language xmlns:dc="http://purl.org/dc/elements/1.1/">${goodLanguage(language, 'en')}</dc:language>${end}`)
    if (fixed !== opf) {
      pages.set(opfPath, fixed.replace(DECLARATION, '<?xml version="1.0" encoding="utf-8"?>\n'))
      repairs.add('language')
    }
  }

  if (!repairs.size) return null
  for (const [name, text] of pages) entries[name] = strToU8(text)
  return { out: zipEpub(entries), repairs: [...repairs] }
}

/** For offload(): the same for a book on disk. */
export function repairEpubFile(file: string, language?: string) {
  return repairEpub(new Uint8Array(readFileSync(file)), language)
}
