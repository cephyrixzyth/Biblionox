import type { View } from 'foliate-js/view.js'
import { locateSentences } from './locate'
import type { TimedSentence } from './timing'

const HIGHLIGHT_NAME = 'bnx-readalong'
const FALLBACK_COLOR = 'rgba(245, 197, 66, 0.45)'

/** CSS for chapter documents: how the sentence being read looks. */
export const READALONG_CSS = `::highlight(${HIGHLIGHT_NAME}) { background-color: ${FALLBACK_COLOR}; color: inherit; }`

interface HighlightWindow extends Window {
  Highlight?: new (...ranges: Range[]) => unknown
  CSS: typeof CSS & { highlights?: Map<string, unknown> }
}

function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const d = doc as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  const pos = d.caretPositionFromPoint?.(x, y)
  if (pos) return { node: pos.offsetNode, offset: pos.offset }
  const r = d.caretRangeFromPoint?.(x, y)
  return r ? { node: r.startContainer, offset: r.startOffset } : null
}

/**
 * Highlights the sentence being narrated in the foliate view and keeps it on screen. Sentences are
 * found in the original book's text, so the book, its positions and its highlights stay as they are.
 */
export class ReadAlongController {
  private ranges = new Map<number, Map<string, Range>>()
  private bySection = new Map<string, TimedSentence[]>()
  private current = -1
  private pending = -1
  private fallbackCfi: string | null = null
  enabled = true

  constructor(
    private readonly view: View,
    private readonly sentences: TimedSentence[],
    /** Called when a sentence is tapped: the player should go there. */
    private readonly onPick: (s: TimedSentence) => void
  ) {
    for (const s of sentences) this.bySection.set(s.href, [...(this.bySection.get(s.href) ?? []), s])
  }

  private hrefOf(index: number): string | undefined {
    return (this.view.book as unknown as { sections?: { id?: string }[] }).sections?.[index]?.id
  }

  private indexOf(href: string): number {
    const sections = (this.view.book as unknown as { sections?: { id?: string }[] }).sections ?? []
    return sections.findIndex((s) => s.id === href)
  }

  /** Call on each foliate "load": finds this chapter's sentences and listens for taps. */
  attach(doc: Document, index: number) {
    const href = this.hrefOf(index)
    const list = href ? (this.bySection.get(href) ?? []) : []
    this.ranges.set(index, locateSentences(doc, list))
    doc.addEventListener('click', (e) => {
      if (!this.enabled) return
      const sel = doc.getSelection()
      if (sel && !sel.isCollapsed) return
      const caret = caretAt(doc, e.clientX, e.clientY)
      if (!caret) return
      const ranges = this.ranges.get(index)
      for (const s of list) {
        const r = ranges?.get(s.id)
        if (r && r.isPointInRange(caret.node, caret.offset)) return this.onPick(s)
      }
    })
    if (this.pending >= 0 && this.sentences[this.pending]?.href === href) {
      const p = this.pending
      this.pending = -1
      this.current = -1
      void this.show(p)
    }
  }

  get currentIndex() {
    return this.current
  }

  /** Highlights sentence i and turns the page to it if it is off screen. */
  async show(i: number) {
    if (!this.enabled || i === this.current) return
    const s = this.sentences[i]
    this.current = i
    if (!s) return this.clear()
    const index = this.indexOf(s.href)
    const range = this.ranges.get(index)?.get(s.id)
    if (!range) {
      // The chapter isn't open yet: open it, and finish once it has loaded.
      if (index >= 0 && !this.ranges.has(index)) {
        this.pending = i
        await this.view.goTo(index)
      }
      return
    }
    this.paint(range, index)
    const visible = this.view.lastLocation?.range
    let onScreen: boolean
    try {
      onScreen = !!visible && visible.startContainer.ownerDocument === range.startContainer.ownerDocument && visible.isPointInRange(range.startContainer, range.startOffset)
    } catch {
      onScreen = false
    }
    if (!onScreen) await this.view.goTo(this.view.getCFI(index, range))
  }

  private paint(range: Range, index: number) {
    const win = range.startContainer.ownerDocument?.defaultView as HighlightWindow | null
    if (win?.Highlight && win.CSS?.highlights) {
      win.CSS.highlights.set(HIGHLIGHT_NAME, new win.Highlight(range))
      return
    }
    // Browsers without the highlight API: draw it as an annotation overlay instead.
    if (this.fallbackCfi) void this.view.deleteAnnotation({ value: this.fallbackCfi })
    this.fallbackCfi = this.view.getCFI(index, range)
    void this.view.addAnnotation({ value: this.fallbackCfi, color: FALLBACK_COLOR })
  }

  clear() {
    for (const { doc } of this.view.renderer?.getContents?.() ?? []) (doc.defaultView as HighlightWindow | null)?.CSS?.highlights?.delete(HIGHLIGHT_NAME)
    if (this.fallbackCfi) void this.view.deleteAnnotation({ value: this.fallbackCfi })
    this.fallbackCfi = null
    this.current = -1
  }

  /** The first sentence on screen, for "play from here". */
  firstVisible(): TimedSentence | null {
    const visible = this.view.lastLocation?.range
    if (!visible) return null
    for (const { index } of this.view.renderer.getContents()) {
      const href = this.hrefOf(index)
      const ranges = this.ranges.get(index)
      for (const s of href ? (this.bySection.get(href) ?? []) : []) {
        const r = ranges?.get(s.id)
        try {
          if (r && visible.startContainer.ownerDocument === r.startContainer.ownerDocument && (visible.isPointInRange(r.startContainer, r.startOffset) || r.isPointInRange(visible.startContainer, visible.startOffset))) return s
        } catch {
          /* different documents */
        }
      }
    }
    return null
  }

  /** Sentences in this chapter that were found in the text (for diagnostics and tests). */
  foundIn(index: number): number {
    return this.ranges.get(index)?.size ?? 0
  }
}
