import type { View } from 'foliate-js/view.js'

export type NarratorState = 'stopped' | 'playing' | 'paused'
const SPOKEN = 'bnx-spoken'
const STYLE = `.${SPOKEN} { background: rgba(255, 213, 79, 0.55) !important; color: #000 !important; border-radius: 0.15em; }`

/** Words on a page and the stretch of sound that says them. */
export interface Spoken {
  text: string
  src: string
  begin: number
  end: number
}

/** Whether a book brings its own narration, timed to its words. */
export const hasNarration = (view: View) => !!view.book.sections?.some((s) => s.mediaOverlay)

/** "1:02.5", "62.5s", "1.5min" or "250ms" in seconds. */
export function clock(value: string | null): number | null {
  if (!value) return null
  const parts = value.trim().split(':').map((x) => parseFloat(x))
  if (parts.some(Number.isNaN)) return null
  if (parts.length > 1) return parts.reduce((a, x) => a * 60 + x, 0)
  const unit = { ms: 0.001, min: 60, h: 3600 }[/[a-z]+$/.exec(value.trim())?.[0] ?? ''] ?? 1
  return parts[0] * unit
}

/** A file's address inside the book, from one written beside another file there. */
export function inBook(address: string, beside: string): string {
  const [path, hash] = address.split('#')
  const url = new URL(path, `http://book/${beside.split('/').map(encodeURIComponent).join('/')}`)
  return decodeURIComponent(url.pathname.slice(1)) + (hash === undefined ? '' : `#${hash}`)
}

/** What a narration file says is read, in order. */
export function spokenIn(xml: string, href: string): Spoken[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  return [...doc.getElementsByTagNameNS('*', 'par')].flatMap((par) => {
    const text = par.getElementsByTagNameNS('*', 'text')[0]?.getAttribute('src')
    const audio = par.getElementsByTagNameNS('*', 'audio')[0]
    const src = audio?.getAttribute('src')
    if (!text || !src) return []
    return [{ text: inBook(text, href), src: inBook(src, href), begin: clock(audio.getAttribute('clipBegin')) ?? 0, end: clock(audio.getAttribute('clipEnd')) ?? Infinity }]
  })
}

/**
 * Plays the narration that comes inside a book, marking the words as they are said and turning the
 * pages. The library that opens the book has a player too, but it loses its place on facing pages
 * and says nothing in Safari.
 */
export class Narrator {
  /** One for the whole book: a phone lets a page go on playing only through the element that was first allowed to. */
  private audio = new Audio()
  private loadedSrc: string | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  private pages = new WeakMap<Document, number>()
  private marked: Element | null = null
  private section = -1
  private items: Spoken[] = []
  private at = -1
  /** Counts the starts, so one that was overtaken while loading gives up. */
  private run = 0
  private rate = 1
  state: NarratorState = 'stopped'

  constructor(
    private view: View,
    private changed: (state: NarratorState, words: string | null, error?: string) => void
  ) {
    this.audio.preload = 'auto'
    this.audio.addEventListener('ended', () => this.state === 'playing' && void this.play(this.at + 1))
    view.addEventListener('load', this.loaded)
    view.renderer.addEventListener('relocate', this.turned)
  }

  /** Told of each page as it opens, since pages in view don't say which they are. */
  know(doc: Document, index: number) {
    this.pages.set(doc, index)
  }
  private loaded = (e: Event) => {
    const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail
    this.know(doc, index)
  }

  private open() {
    return this.view.renderer
      .getContents()
      .map(({ doc, index }) => ({ doc, index: (index as number | undefined) ?? this.pages.get(doc) ?? -1 }))
      .filter((c) => c.doc && c.index >= 0)
      .sort((a, b) => a.index - b.index)
  }

  private set(state: NarratorState, words: string | null, error?: string) {
    this.state = state
    this.changed(state, words, error)
  }

  /** Someone turned the page while it was reading: go on from the page they turned to. */
  private turned = (e: Event) => {
    if (this.state !== 'playing' || (e as CustomEvent<{ reason?: string }>).detail.reason !== 'page') return
    void this.start()
  }

  private async load(index: number) {
    if (index === this.section) return
    const { sections = [] } = this.view.book
    const href = (sections[index]?.mediaOverlay as { href?: string } | null | undefined)?.href
    const xml = href ? await this.view.book.loadText?.(href) : null
    const page = sections[index]?.id
    this.items = xml ? spokenIn(xml, href!).filter((i) => i.text.split('#')[0] === page) : []
    this.section = index
    this.at = -1
  }

  /** From the first words on the page that is open. */
  async start() {
    const [first] = this.open()
    if (!first) return
    const run = ++this.run
    this.set('playing', null)
    try {
      await this.load(first.index)
    } catch (err) {
      return this.fail(err)
    }
    if (run !== this.run) return
    const from = this.view.lastLocation?.range
    const here = from && from.startContainer.getRootNode() === first.doc ? from : null
    const i = this.items.findIndex((item) => {
      const el = here && this.find(first.doc, item.text)
      return !el || here.comparePoint(el, 0) >= 0
    })
    await this.play(i < 0 ? this.items.length : i)
  }

  /** Plays one stretch; past the last of a page it is the next page's first, and before the first the last of the page before. */
  private async play(i: number): Promise<void> {
    const run = ++this.run
    const { sections = [] } = this.view.book
    try {
      while (i >= this.items.length) {
        if (this.section + 1 >= sections.length) return this.stop()
        await this.load(this.section + 1)
        if (run !== this.run) return
        i = 0
      }
      while (i < 0) {
        if (this.section <= 0) {
          i = 0
          break
        }
        await this.load(this.section - 1)
        if (run !== this.run) return
        i = this.items.length - 1
      }
      const item = this.items[i]
      if (!item) return this.stop()
      const goesOn = this.state === 'playing' && !this.audio.paused && item.src === this.loadedSrc && Math.abs(this.audio.currentTime - item.begin) < 0.3
      this.at = i
      if (!goesOn) {
        this.audio.pause()
        if (item.src !== this.loadedSrc) await this.fetch(item.src)
        if (run !== this.run) return
        this.audio.currentTime = item.begin
      }
      await this.show(item.text)
      if (run !== this.run || this.state !== 'playing') return
      if (!goesOn) await this.sound()
    } catch (err) {
      if (run === this.run) this.fail(err)
    }
  }

  private async fetch(src: string) {
    const blob = await this.view.book.loadBlob!(src)
    const type = this.view.book.resources?.manifest?.find((m) => m.href === src)?.mediaType
    if (this.audio.src) URL.revokeObjectURL(this.audio.src)
    // Safari plays only what it is told the kind of.
    this.audio.src = URL.createObjectURL(type ? new Blob([blob], { type }) : blob)
    this.loadedSrc = src
    this.audio.load()
    if (this.audio.readyState < 1)
      await new Promise<void>((done, refuse) => {
        this.audio.addEventListener('loadedmetadata', () => done(), { once: true })
        this.audio.addEventListener('error', () => refuse(new Error(this.audio.error?.message || src)), { once: true })
      })
  }

  private async sound() {
    this.audio.playbackRate = this.rate
    clearInterval(this.timer)
    this.timer = setInterval(() => {
      const item = this.items[this.at]
      if (this.state === 'playing' && item && this.audio.currentTime >= item.end - 0.03) void this.play(this.at + 1)
    }, 60)
    try {
      await this.audio.play()
    } catch (err) {
      // The browser wants another press first; or a pause came before the sound did.
      if ((err as Error).name === 'NotAllowedError') this.pause()
      else if ((err as Error).name !== 'AbortError') throw err
    }
  }

  private fail(err: unknown) {
    this.stop()
    this.set('stopped', null, (err as Error).message)
  }

  pause() {
    this.audio.pause()
    this.set('paused', this.words())
  }
  resume() {
    this.set('playing', this.words())
    void this.sound().catch((e) => this.fail(e))
  }
  skip(by: 1 | -1) {
    if (this.state === 'paused') this.state = 'playing'
    this.audio.pause()
    void this.play(this.at + by)
  }
  setRate(rate: number) {
    this.rate = rate
    this.audio.playbackRate = rate
  }
  stop() {
    this.run++
    clearInterval(this.timer)
    this.audio.pause()
    this.unmark()
    this.section = -1
    this.set('stopped', null)
  }
  destroy() {
    this.changed = () => undefined
    this.stop()
    if (this.audio.src) URL.revokeObjectURL(this.audio.src)
    this.view.removeEventListener('load', this.loaded)
    this.view.renderer?.removeEventListener('relocate', this.turned)
  }

  private words = () => this.marked?.textContent?.replace(/\s+/g, ' ').trim() || null
  private find = (doc: Document, address: string) => {
    const id = address.split('#')[1]
    return id ? doc.getElementById(decodeURIComponent(id)) : null
  }
  private unmark() {
    this.marked?.classList.remove(SPOKEN, ...this.own())
    this.marked = null
  }
  /** The mark the book itself asks for, when it has one. */
  private own = () => [this.view.book.media?.activeClass].filter((c): c is string => !!c && !/\s/.test(c))

  private async show(address: string) {
    const target = this.view.resolveNavigation(address)
    if (!target) return
    // Facing pages are both open already; running text is turned to where the words are.
    if (!this.view.isFixedLayout || !this.open().some((c) => c.index === target.index)) await this.view.renderer.goTo(target)
    if (this.state === 'stopped') return
    const page = this.open().find((c) => c.index === target.index)
    const el = page && this.find(page.doc, address)
    this.unmark()
    if (!page || !el) return
    if (!page.doc.getElementById(`${SPOKEN}-style`)) {
      const style = page.doc.createElement('style')
      style.id = `${SPOKEN}-style`
      style.textContent = STYLE
      page.doc.head?.append(style)
    }
    const own = this.own()
    el.classList.add(...(own.length ? own : [SPOKEN]))
    this.marked = el
    this.set(this.state, this.words())
  }
}
