import { TTS } from 'foliate-js/tts.js'
import { cleanedAway } from './cleanUp'
import type { View } from 'foliate-js/view.js'

export const READALOUD_HIGHLIGHT = 'bnx-readaloud'
/** CSS for chapter documents: how the sentence being read looks. */
export const READALOUD_CSS = `::highlight(${READALOUD_HIGHLIGHT}) { background-color: rgba(120, 170, 255, 0.4); color: inherit; }`

export interface Segment {
  mark: string | null
  text: string
}

/** The sentences of one block of SSML (from the book's text), each with the mark that locates it. */
export function segmentsOf(ssml: string): { lang: string | null; segments: Segment[] } {
  const doc = new DOMParser().parseFromString(ssml, 'application/xml')
  const root = doc.documentElement
  const lang = root.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang') || root.getAttribute('xml:lang')
  const segments: Segment[] = []
  let current: Segment = { mark: null, text: '' }
  const walk = (node: Node) => {
    for (let n = node.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === Node.TEXT_NODE || n.nodeType === Node.CDATA_SECTION_NODE) current.text += n.textContent
      else if (n.nodeType === Node.ELEMENT_NODE) {
        const el = n as Element
        if (el.localName === 'mark') {
          if (current.text.trim()) segments.push(current)
          current = { mark: el.getAttribute('name'), text: '' }
        } else if (el.localName === 'break') current.text += ' '
        else walk(el)
      }
    }
  }
  walk(root)
  if (current.text.trim()) segments.push(current)
  for (const s of segments) s.text = s.text.replace(/\s+/g, ' ').trim()
  return { lang, segments }
}

export interface Voice {
  /** For the device: the voice's name; for the server: the voice id. */
  id: string
  label: string
  lang: string | null
}

/** Marks in a book's own text that are not read: note numbers, page numbers and tables, and what the person had left out. */
export function skippedAloud(el: Element): boolean {
  if (cleanedAway(el)) return true
  const type = el.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || el.getAttribute('epub:type') || ''
  const role = el.getAttribute('role') ?? ''
  if (/\b(noteref|pagebreak)\b/.test(type) || /\bdoc-(noteref|pagebreak)\b/.test(role)) return true
  if (/\b(pagenum|page-?number|pageno|noteref)\b/i.test(el.getAttribute('class') ?? '')) return true
  const name = el.localName.toLowerCase()
  if (name === 'table') return !/^(presentation|none)$/.test(role)
  return name === 'sup' && !!el.querySelector('a') && /^[\s\d,*†‡]+$/.test(el.textContent ?? '')
}

type Segmented = (strings: string[], makeRange: (a: number, i: number, b: number, j: number) => Range) => Iterable<[string, Range]>

/**
 * The text of a range (or of a copy of it) handed to the sentence splitter, leaving out what is not
 * read. The copy is what gets spoken, so those parts are removed from it outright.
 */
export function* walkSpoken(source: Range | DocumentFragment | Document, split: Segmented): Generator<[string, Range]> {
  const range = 'commonAncestorContainer' in source ? source : null
  if (!range) for (const el of Array.from((source as DocumentFragment).querySelectorAll('*'))) if (skippedAloud(el)) el.remove()
  const root: Node = range ? range.commonAncestorContainer : ((source as Document).body ?? source)
  const doc = root.ownerDocument ?? (root as Document)
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION, {
    acceptNode: (node) => {
      if (node.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT
      const el = node as Element
      return /^(script|style)$/i.test(el.localName) || skippedAloud(el) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
    }
  })
  const nodes: Node[] = root.nodeType === Node.ELEMENT_NODE || root.nodeType === Node.DOCUMENT_FRAGMENT_NODE || root.nodeType === Node.DOCUMENT_NODE ? [] : [root]
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const where = range ? range.comparePoint(n, 0) : 0
    if (where > 0) break
    if (where === 0) nodes.push(n)
  }
  yield* split(
    nodes.map((n) => n.nodeValue ?? ''),
    (a, i, b, j) => {
      const made = doc.createRange()
      made.setStart(nodes[a], i)
      made.setEnd(nodes[b], j)
      return made
    }
  )
}

export interface Speaker {
  speak(text: string, lang: string | null, signal: AbortSignal): Promise<void>
  /** Called with the next sentence while one is spoken, so server audio is fetched ahead. */
  prepare?(text: string): void
}

/** The device's own voices, through the browser. */
export function deviceSpeaker(opts: { voice: string | null; rate: number }): Speaker {
  return {
    speak(text, lang, signal) {
      return new Promise<void>((resolve, reject) => {
        const synth = window.speechSynthesis
        if (!synth) return reject(new Error('This browser has no speech voices'))
        const u = new SpeechSynthesisUtterance(text)
        const voice = synth.getVoices().find((v) => v.name === opts.voice) ?? (lang ? synth.getVoices().find((v) => v.lang.toLowerCase().startsWith(lang.toLowerCase().split('-')[0])) : undefined)
        if (voice) u.voice = voice
        if (lang) u.lang = lang
        u.rate = opts.rate
        u.onend = () => resolve()
        u.onerror = (e) => (e.error === 'interrupted' || e.error === 'canceled' ? resolve() : reject(new Error(e.error)))
        signal.addEventListener('abort', () => synth.cancel(), { once: true })
        synth.speak(u)
      })
    }
  }
}

export function deviceVoices(): Voice[] {
  return (window.speechSynthesis?.getVoices() ?? []).map((v) => ({ id: v.name, label: `${v.name} (${v.lang})`, lang: v.lang }))
}

/** The server's voices: each sentence is fetched as audio and played, the next one fetched meanwhile. */
export function serverSpeaker(fetchAudio: (text: string, signal?: AbortSignal) => Promise<Blob>, rate: number): Speaker {
  const ahead = new Map<string, Promise<Blob>>()
  const get = (text: string) => {
    let p = ahead.get(text)
    if (!p) {
      p = fetchAudio(text)
      ahead.set(text, p)
      // A fetch that failed is not kept, or pressing play again would get the same failure back.
      p.catch(() => ahead.get(text) === p && ahead.delete(text))
      // Keep only a few sentences ahead.
      if (ahead.size > 4) ahead.delete(ahead.keys().next().value!)
    }
    return p
  }
  return {
    prepare(text) {
      void get(text).catch(() => undefined)
    },
    async speak(text, _lang, signal) {
      const blob = await get(text)
      ahead.delete(text)
      if (signal.aborted) return
      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      audio.playbackRate = rate
      try {
        await new Promise<void>((resolve, reject) => {
          audio.onended = () => resolve()
          audio.onerror = () => reject(new Error('The voice audio could not be played'))
          signal.addEventListener('abort', () => (audio.pause(), resolve()), { once: true })
          audio.play().catch(reject)
        })
      } finally {
        URL.revokeObjectURL(url)
      }
    }
  }
}

interface HighlightWindow extends Window {
  Highlight?: new (...ranges: Range[]) => unknown
  CSS: typeof CSS & { highlights?: Map<string, unknown> }
}

export type ReadAloudState = 'stopped' | 'playing' | 'paused'

/**
 * Reads the book aloud a sentence at a time from the page on screen, highlighting each sentence
 * and turning pages and chapters as it goes.
 */
export class ReadAloud {
  private tts: TTS | null = null
  private doc: Document | null = null
  private segments: Segment[] = []
  private lang: string | null = null
  private at = 0
  private run: AbortController | null = null
  state: ReadAloudState = 'stopped'

  constructor(
    private readonly view: View,
    private speaker: Speaker,
    private readonly onChange: (state: ReadAloudState, text: string | null, error?: string) => void,
    /** A sentence as the voice should be given it; the book and its highlight keep their own words. */
    private sayable: (text: string, lang: string | null) => string = (text) => text
  ) {}


  setSpeaker(s: Speaker) {
    this.speaker = s
    if (this.state === 'playing') void this.play()
  }

  private current() {
    const [c] = this.view.renderer.getContents()
    return c ?? null
  }

  private prepare(): boolean {
    const c = this.current()
    if (!c) return false
    if (this.doc !== c.doc || !this.tts) {
      this.doc = c.doc
      this.tts = new TTS(c.doc, walkSpoken as never, (range: Range) => this.highlight(range), 'sentence')
    }
    return true
  }

  private highlight(range: Range) {
    const win = range.startContainer.ownerDocument?.defaultView as HighlightWindow | null
    if (win?.Highlight && win.CSS.highlights) win.CSS.highlights.set(READALOUD_HIGHLIGHT, new win.Highlight(range))
    void this.view.renderer.scrollToAnchor?.(range)
  }

  private clearHighlight() {
    for (const { doc } of this.view.renderer.getContents()) (doc.defaultView as HighlightWindow | null)?.CSS.highlights?.delete(READALOUD_HIGHLIGHT)
  }

  private load(ssml: string | undefined): boolean {
    if (!ssml) return false
    const { lang, segments } = segmentsOf(ssml)
    this.lang = lang ?? this.doc?.documentElement.lang ?? null
    this.segments = segments
    this.at = 0
    return true
  }

  /** Starts at the selection, or at the top of the page on screen. */
  async start(from?: Range | null) {
    this.stop()
    if (!this.prepare()) return
    const tts = this.tts!
    let ssml: string | undefined
    if (from) ssml = tts.from(from)
    else {
      const visible = this.view.lastLocation?.range
      ssml = visible && visible.startContainer.ownerDocument === this.doc ? tts.from(visible) : tts.start()
    }
    if (!this.load(ssml) && !(await this.nextBlock())) return this.finish()
    await this.play()
  }

  /** The next block of text: in this chapter, or the next chapter that has text. */
  private async nextBlock(): Promise<boolean> {
    for (let guard = 0; guard < 50; guard++) {
      if (this.load(this.tts?.next())) {
        if (this.segments.length) return true
        continue
      }
      const before = this.current()?.index
      await this.view.renderer.nextSection?.()
      const after = this.current()
      if (!after || after.index === before) return false
      this.tts = null
      this.prepare()
      if (this.load(this.tts!.start()) && this.segments.length) return true
    }
    return false
  }

  private async play() {
    this.run?.abort()
    const run = new AbortController()
    this.run = run
    this.state = 'playing'
    try {
      for (;;) {
        while (this.at < this.segments.length) {
          if (run.signal.aborted) return
          const seg = this.segments[this.at]
          if (seg.mark) this.tts?.setMark(seg.mark)
          this.onChange('playing', seg.text)
          const next = this.segments[this.at + 1]
          const ahead = next && this.sayable(next.text, this.lang)
          if (ahead) this.speaker.prepare?.(ahead)
          const words = this.sayable(seg.text, this.lang)
          // A sentence that was all markers or ornaments has nothing to say.
          if (words) await this.speaker.speak(words, this.lang, run.signal)
          if (run.signal.aborted) return
          this.at++
        }
        if (!(await this.nextBlock())) return this.finish()
      }
    } catch (err) {
      if (run.signal.aborted) return
      this.state = 'paused'
      this.onChange('paused', null, (err as Error).message)
    }
  }

  private finish() {
    this.state = 'stopped'
    this.clearHighlight()
    this.onChange('stopped', null)
  }

  pause() {
    if (this.state !== 'playing') return
    this.run?.abort()
    this.state = 'paused'
    this.onChange('paused', this.segments[this.at]?.text ?? null)
  }

  resume() {
    if (this.state === 'paused') void this.play()
  }

  toggle() {
    if (this.state === 'playing') this.pause()
    else if (this.state === 'paused') this.resume()
    else void this.start()
  }

  skip(by: 1 | -1) {
    if (this.state === 'stopped') return
    this.run?.abort()
    if (by > 0) this.at = Math.min(this.at + 1, this.segments.length)
    else if (this.at > 0) this.at--
    else {
      const ssml = this.tts?.prev()
      if (this.load(ssml)) this.at = Math.max(0, this.segments.length - 1)
    }
    void this.play()
  }

  stop() {
    this.run?.abort()
    this.run = null
    if (this.state !== 'stopped') this.finish()
  }
}
