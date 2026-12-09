import type { SentenceKind, SyncMap, SyncMapChapter, SyncMapSentence } from '@biblionox/sdk'
import { XMLParser } from 'fast-xml-parser'
import { strFromU8, unzipSync } from 'fflate'
import path from 'node:path/posix'

/** One leaf of a guided navigation document: a sentence and the audio clip that speaks it. */
interface GuidedItem {
  textref?: string
  audioref?: string
  role?: string[]
  children?: GuidedItem[]
}

interface ReportSpineItem {
  href: string
  title?: string | null
  status?: string
  sentenceCount?: number
  matchedSentenceCount?: number
  score?: number | null
}

export interface BuildOptions {
  /** The aligner's guided navigation package (a zip of JSON documents). */
  gnp: Uint8Array
  /** The EPUB after markup, with an element around each sentence. */
  markedEpub: Uint8Array
  /** The EPUB as it came in; text files that markup changed or added are returned. */
  originalEpub?: Uint8Array
  /** Audio tracks in order; names are the file names the aligner saw. */
  tracks: { name: string; duration: number | null }[]
  language: string
  model: string
  /** The aligner's JSON report, for chapter titles, status and scores. */
  report?: { spine?: ReportSpineItem[] } | null
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  preserveOrder: true,
  trimValues: false,
  processEntities: true,
  htmlEntities: true,
  parseTagValue: false
})

type XmlNode = Record<string, unknown>

function decodePath(p: string) {
  try {
    return decodeURIComponent(p)
  } catch {
    return p
  }
}

/** "OEBPS/Audio/01.mp3#t=1.5,3.25" → { file: "01.mp3", start: 1.5, end: 3.25 } */
export function parseAudioRef(ref: string): { file: string; start: number; end: number } | null {
  const [file, frag = ''] = ref.split('#')
  const m = /t=([\d.]+)?,([\d.]+)/.exec(frag)
  if (!m) return null
  return { file: decodePath(path.basename(file)), start: Number(m[1] ?? 0), end: Number(m[2]) }
}

function kindOf(roles: string[] | undefined): SentenceKind | null {
  // Roles carry a vocabulary prefix ("vocab:matched"); only the part after the colon matters.
  const names = (roles ?? []).map((r) => r.slice(r.lastIndexOf(':') + 1))
  if (names.includes('audio-only')) return null
  if (names.includes('interpolated')) return 'interpolated'
  if (names.some((n) => n === 'dropped' || n === 'unmatched' || n === 'unread')) return 'unread'
  return 'matched'
}

function leaves(items: GuidedItem[] | undefined, out: GuidedItem[] = []): GuidedItem[] {
  for (const item of items ?? []) {
    if (item.children?.length) leaves(item.children, out)
    else if (item.textref?.includes('#')) out.push(item)
  }
  return out
}

/** Text of every element whose id is in `ids`; nested sentence elements keep their own text. */
export function sentenceTexts(xhtml: string, ids: Set<string>): Map<string, string> {
  const texts = new Map<string, string>()
  const walk = (nodes: XmlNode[], current: string | null) => {
    for (const node of nodes) {
      if ('#text' in node) {
        if (current) texts.set(current, (texts.get(current) ?? '') + String(node['#text']))
        continue
      }
      const tag = Object.keys(node).find((k) => k !== ':@')
      if (!tag || tag.startsWith('?') || tag === 'head' || tag === 'script' || tag === 'style') continue
      const attrs = (node[':@'] ?? {}) as Record<string, string>
      const id = attrs.id && ids.has(attrs.id) ? attrs.id : current
      walk((node[tag] as XmlNode[]) ?? [], id)
    }
  }
  walk(parser.parse(xhtml) as XmlNode[], null)
  for (const [id, t] of texts) texts.set(id, t.replace(/\s+/g, ' ').trim())
  return texts
}

function opfDir(files: Record<string, Uint8Array>): string {
  const container = files['META-INF/container.xml']
  const m = container ? /full-path="([^"]+)"/.exec(strFromU8(container)) : null
  return m ? path.dirname(m[1]) : ''
}

const TEXT_FILE = /\.(x?html?|opf|ncx|css|xml)$/i

const round = (n: number) => Math.round(n * 1000) / 1000

/** Turns the aligner's output into Biblionox's sync map plus the marked-up chapters. */
export function buildSyncMap(o: BuildOptions): { map: SyncMap; markup: Record<string, string> } {
  const gnp = unzipSync(o.gnp)
  const epub = unzipSync(o.markedEpub)
  const manifest = JSON.parse(strFromU8(gnp['manifest.json'])) as { readingOrder?: { href: string }[] }
  const trackIndex = new Map(o.tracks.map((t, i) => [t.name, i]))

  const sentences: SyncMapSentence[] = []
  const hrefsInOrder: string[] = []
  let unread = 0
  for (const doc of manifest.readingOrder ?? []) {
    const raw = gnp[doc.href]
    if (!raw) continue
    const items = leaves((JSON.parse(strFromU8(raw)) as { guided?: GuidedItem[] }).guided)
    for (const item of items) {
      const kind = kindOf(item.role)
      if (!kind) continue
      const [href, id] = decodePath(item.textref!).split('#')
      const audio = item.audioref ? parseAudioRef(item.audioref) : null
      const track = audio ? trackIndex.get(audio.file) : undefined
      if (!audio || track === undefined) {
        unread++
        continue
      }
      if (!hrefsInOrder.includes(href)) hrefsInOrder.push(href)
      sentences.push({ id, href, text: '', track, start: round(audio.start), end: round(audio.end), kind })
    }
  }

  // Text files that markup changed or added (chapters, and the package file if it was upgraded),
  // so the server can build an EPUB 3 with media overlays without the alignment service.
  const markup: Record<string, string> = {}
  const original = o.originalEpub ? unzipSync(o.originalEpub) : null
  for (const [name, bytes] of Object.entries(epub)) {
    if (!TEXT_FILE.test(name)) continue
    const before = original?.[name]
    if (original && before && Buffer.compare(Buffer.from(before), Buffer.from(bytes)) === 0) continue
    if (!original && !hrefsInOrder.includes(name)) continue
    markup[name] = strFromU8(bytes)
  }

  // Sentence text, taken from the marked-up chapters.
  for (const href of hrefsInOrder) {
    const raw = epub[href]
    if (!raw) continue
    const xhtml = strFromU8(raw)
    markup[href] ??= xhtml
    const list = sentences.filter((s) => s.href === href)
    const texts = sentenceTexts(xhtml, new Set(list.map((s) => s.id)))
    for (const s of list) s.text = texts.get(s.id) ?? ''
  }

  const dir = opfDir(epub)
  const spine = o.report?.spine ?? []
  const chapters: SyncMapChapter[] = spine.length
    ? spine.map((c) => {
        const href = dir ? `${dir}/${c.href}` : c.href
        const list = sentences.filter((s) => s.href === href)
        return {
          href,
          title: c.title ?? null,
          status: c.status ?? (list.length ? 'aligned' : 'skipped'),
          sentences: c.sentenceCount ?? list.length,
          matched: c.matchedSentenceCount ?? list.filter((s) => s.kind === 'matched').length,
          score: c.score ?? null
        }
      })
    : hrefsInOrder.map((href) => {
        const list = sentences.filter((s) => s.href === href)
        return { href, title: null, status: 'aligned', sentences: list.length, matched: list.filter((s) => s.kind === 'matched').length, score: null }
      })

  const audioSeconds = o.tracks.reduce((n, t) => n + (t.duration ?? 0), 0)
  const alignedSeconds = sentences.reduce((n, s) => n + Math.max(0, s.end - s.start), 0)
  const map: SyncMap = {
    version: 1,
    language: o.language,
    granularity: 'sentence',
    model: o.model,
    tracks: o.tracks,
    chapters,
    sentences,
    stats: {
      sentences: sentences.length + unread,
      matched: sentences.filter((s) => s.kind === 'matched').length,
      interpolated: sentences.filter((s) => s.kind === 'interpolated').length,
      unread: unread + sentences.filter((s) => s.kind === 'unread').length,
      audioSeconds: round(audioSeconds),
      alignedSeconds: round(alignedSeconds)
    }
  }
  return { map, markup }
}
