import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import { constants, gunzipSync, inflateRawSync } from 'node:zlib'

/**
 * Word lookup for the readers. Dictionaries in StarDict format (.ifo, .idx, .dict or .dict.dz,
 * optionally .syn) go in DICT_DIR, one folder or set of files each. With DICTIONARY_ONLINE=on,
 * words no local dictionary has are also looked up on Wiktionary.
 */

export interface DictionaryEntry {
  dictionary: string
  word: string
  /** "html" is untrusted markup for the client to clean; "text" is plain. */
  kind: 'html' | 'text'
  definition: string
}

export interface DictionaryInfo {
  id: string
  name: string
  words: number
  /** From the folder or file name, when it ends in a language pair such as "-en-es" or ".es". */
  language: string | null
}

/** A dictzip (or plain gzip, or plain) .dict file, read in pieces. */
class DictData {
  private chunkLen = 0
  private chunks: { offset: number; size: number }[] = []
  private whole: Buffer | null = null
  private fd: number | null = null

  constructor(private readonly file: string) {
    if (!file.endsWith('.dz')) {
      this.whole = readFileSync(file)
      return
    }
    const fd = openSync(file, 'r')
    const head = Buffer.alloc(Math.min(65_536 + 64, statSync(file).size))
    readSync(fd, head, 0, head.length, 0)
    const flags = head[3]
    let pos = 10
    let found = false
    if (flags & 4) {
      const xlen = head.readUInt16LE(pos)
      const end = pos + 2 + xlen
      let p = pos + 2
      while (p + 4 <= end) {
        const si = head.toString('latin1', p, p + 2)
        const len = head.readUInt16LE(p + 2)
        if (si === 'RA') {
          this.chunkLen = head.readUInt16LE(p + 6)
          const count = head.readUInt16LE(p + 8)
          let offset = 0
          for (let i = 0; i < count; i++) {
            const size = head.readUInt16LE(p + 10 + i * 2)
            this.chunks.push({ offset, size })
            offset += size
          }
          found = true
        }
        p += 4 + len
      }
      pos = end
    }
    if (flags & 8) pos = head.indexOf(0, pos) + 1
    if (flags & 16) pos = head.indexOf(0, pos) + 1
    if (flags & 2) pos += 2
    if (!found) {
      closeSync(fd)
      this.whole = gunzipSync(readFileSync(file))
      return
    }
    for (const c of this.chunks) c.offset += pos
    this.fd = fd
  }

  read(offset: number, size: number): Buffer {
    if (this.whole) return this.whole.subarray(offset, offset + size)
    const first = Math.floor(offset / this.chunkLen)
    const last = Math.floor((offset + size - 1) / this.chunkLen)
    const parts: Buffer[] = []
    for (let i = first; i <= last && i < this.chunks.length; i++) {
      const c = this.chunks[i]
      const raw = Buffer.alloc(c.size)
      readSync(this.fd!, raw, 0, c.size, c.offset)
      parts.push(inflateRawSync(raw, { finishFlush: constants.Z_SYNC_FLUSH }))
    }
    const start = offset - first * this.chunkLen
    return Buffer.concat(parts).subarray(start, start + size)
  }

  close() {
    if (this.fd !== null) closeSync(this.fd)
  }
}

export class StarDict {
  readonly info: DictionaryInfo
  private index = new Map<string, number[]>()
  private offsets: number[] = []
  private sizes: number[] = []
  private words: string[] = []
  private types: string | null
  private data: DictData

  constructor(ifoPath: string) {
    const base = ifoPath.slice(0, -'.ifo'.length)
    const ifo = Object.fromEntries(
      readFileSync(ifoPath, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.split('='))
        .filter((p) => p.length >= 2)
        .map(([k, ...v]) => [k.trim(), v.join('=').trim()])
    )
    const name = ifo.bookname || path.basename(base)
    const lang = /[-_.]([a-z]{2,3})$/i.exec(path.basename(base))?.[1]?.toLowerCase() ?? null
    this.types = ifo.sametypesequence || null
    const bits64 = ifo.idxoffsetbits === '64'

    const idxFile = existsSync(`${base}.idx`) ? `${base}.idx` : `${base}.idx.gz`
    const idx = idxFile.endsWith('.gz') ? gunzipSync(readFileSync(idxFile)) : readFileSync(idxFile)
    let p = 0
    while (p < idx.length) {
      const end = idx.indexOf(0, p)
      if (end < 0) break
      const word = idx.toString('utf8', p, end)
      p = end + 1
      const offset = bits64 ? Number(idx.readBigUInt64BE(p)) : idx.readUInt32BE(p)
      p += bits64 ? 8 : 4
      const size = idx.readUInt32BE(p)
      p += 4
      this.add(word, this.words.length)
      this.words.push(word)
      this.offsets.push(offset)
      this.sizes.push(size)
    }
    if (existsSync(`${base}.syn`)) {
      const syn = readFileSync(`${base}.syn`)
      let q = 0
      while (q < syn.length) {
        const end = syn.indexOf(0, q)
        if (end < 0 || end + 4 > syn.length) break
        this.add(syn.toString('utf8', q, end), syn.readUInt32BE(end + 1))
        q = end + 5
      }
    }
    const dictFile = [`${base}.dict.dz`, `${base}.dict`].find((f) => existsSync(f))
    if (!dictFile) throw new Error(`${path.basename(base)} has no .dict file`)
    this.data = new DictData(dictFile)
    this.info = { id: path.basename(base), name, words: this.words.length, language: lang }
  }

  private add(word: string, i: number) {
    const key = word.toLowerCase()
    const list = this.index.get(key)
    if (list) list.push(i)
    else this.index.set(key, [i])
  }

  has(word: string) {
    return this.index.has(word.toLowerCase())
  }

  lookup(word: string): DictionaryEntry[] {
    const hits = this.index.get(word.toLowerCase()) ?? []
    return hits.slice(0, 5).map((i) => ({ dictionary: this.info.name, word: this.words[i], ...this.render(this.data.read(this.offsets[i], this.sizes[i])) }))
  }

  /** An entry's fields as one definition: markup types as HTML, the rest as text. */
  private render(buf: Buffer): { kind: 'html' | 'text'; definition: string } {
    const fields: { type: string; value: string }[] = []
    let p = 0
    const take = (type: string, last: boolean) => {
      if (type === type.toUpperCase() && type !== type.toLowerCase()) {
        // Binary fields (sound, pictures): skip.
        const size = last && this.types ? buf.length - p : buf.readUInt32BE(p)
        p += (last && this.types ? 0 : 4) + size
        return
      }
      const end = last && this.types ? buf.length : buf.indexOf(0, p) < 0 ? buf.length : buf.indexOf(0, p)
      fields.push({ type, value: buf.toString('utf8', p, end) })
      p = end + 1
    }
    if (this.types) {
      for (let i = 0; i < this.types.length && p < buf.length; i++) take(this.types[i], i === this.types.length - 1)
    } else {
      while (p < buf.length) {
        const type = String.fromCharCode(buf[p++])
        take(type, false)
      }
    }
    const markup = fields.some((f) => 'hgxw'.includes(f.type))
    if (!markup) return { kind: 'text', definition: fields.map((f) => (f.type === 't' ? `[${f.value}]` : f.value)).join('\n') }
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    return {
      kind: 'html',
      definition: fields.map((f) => ('hgx'.includes(f.type) ? f.value : f.type === 't' ? `<i>[${esc(f.value)}]</i>` : esc(f.value).replace(/\n/g, '<br>'))).join('<br>')
    }
  }

  close() {
    this.data.close()
  }
}

/** Forms to try for a word as it appears in a sentence: as is, lower case, and simple stems. */
export function candidates(word: string, language: string | null): string[] {
  const w = word
    .normalize('NFC')
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '')
    .replace(/[’']s$/i, '')
  if (!w) return []
  const out = [w, w.toLowerCase()]
  const lower = w.toLowerCase()
  if (!language || language.startsWith('en')) {
    const rules: [RegExp, string][] = [
      [/ies$/, 'y'],
      [/ied$/, 'y'],
      [/(ss|sh|ch|x|z)es$/, '$1'],
      [/s$/, ''],
      [/(.)\1ed$/, '$1'],
      [/(.)\1ing$/, '$1'],
      [/ed$/, ''],
      [/ed$/, 'e'],
      [/ing$/, ''],
      [/ing$/, 'e'],
      [/ier$/, 'y'],
      [/iest$/, 'y'],
      [/er$/, ''],
      [/est$/, ''],
      [/ily$/, 'y'],
      [/ly$/, '']
    ]
    for (const [re, to] of rules) if (re.test(lower) && lower.length > 3) out.push(lower.replace(re, to))
  }
  return [...new Set(out)]
}

export class DictionaryShelf {
  private dicts: StarDict[] = []
  readonly problems: string[] = []

  constructor(dir: string | undefined) {
    if (!dir || !existsSync(dir)) return
    const walk = (d: string, depth: number): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() && depth < 3 ? walk(path.join(d, e.name), depth + 1) : e.name.endsWith('.ifo') ? [path.join(d, e.name)] : []))
    for (const ifo of walk(dir, 0).sort()) {
      try {
        this.dicts.push(new StarDict(ifo))
      } catch (err) {
        this.problems.push(`${path.basename(ifo)}: ${(err as Error).message}`)
      }
    }
  }

  list(): DictionaryInfo[] {
    return this.dicts.map((d) => d.info)
  }

  /** Entries for the first form of the word that any dictionary has. Dictionaries for the book's language come first. */
  lookup(word: string, language: string | null): DictionaryEntry[] {
    const base = language?.split('-')[0].toLowerCase() ?? null
    const ordered = [...this.dicts].sort((a, b) => Number(b.info.language === base) - Number(a.info.language === base))
    for (const form of candidates(word, language)) {
      const found = ordered.filter((d) => d.has(form)).flatMap((d) => d.lookup(form))
      if (found.length) return found
    }
    return []
  }

  close() {
    for (const d of this.dicts) d.close()
  }
}

let wiktionaryBase = 'https://en.wiktionary.org/api/rest_v1/page/definition/'
/** Tests point this at a stand-in. */
export function setWiktionaryBase(url: string) {
  wiktionaryBase = url
}

/** Definitions from Wiktionary, for the book's language where it has them. */
export async function wiktionary(word: string, language: string | null): Promise<DictionaryEntry[]> {
  const base = language?.split('-')[0].toLowerCase() ?? 'en'
  for (const form of candidates(word, language).slice(0, 4)) {
    const res = await fetch(wiktionaryBase + encodeURIComponent(form), {
      headers: { 'User-Agent': 'Biblionox reading server', Accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    }).catch(() => null)
    if (!res?.ok) continue
    const body = (await res.json()) as Record<string, { partOfSpeech?: string; language?: string; definitions?: { definition?: string }[] }[]>
    const groups = body[base] ?? Object.values(body).flat()
    const items = groups
      .map((g) => {
        const defs = (g.definitions ?? []).map((d) => d.definition).filter(Boolean) as string[]
        return defs.length ? `<p><i>${(g.partOfSpeech ?? '').replace(/</g, '&lt;')}</i></p><ol>${defs.map((d) => `<li>${d}</li>`).join('')}</ol>` : ''
      })
      .filter(Boolean)
    if (items.length) return [{ dictionary: 'Wiktionary', word: form, kind: 'html', definition: items.join('') }]
  }
  return []
}
