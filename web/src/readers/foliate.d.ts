// Minimal types for the parts of foliate-js the reader uses.
declare module 'foliate-js/view.js' {
  export interface TocItem {
    label: string
    href: string
    subitems?: TocItem[]
  }
  export interface RelocateDetail {
    fraction: number
    /** The spine item that is open, counted from 0. */
    section?: { current: number; total: number }
    cfi: string
    tocItem?: { label: string; href: string }
    pageItem?: { label: string }
    range: Range
  }
  export interface SearchExcerpt {
    pre: string
    match: string
    post: string
  }
  export type SearchResult = 'done' | { progress?: number; index?: number; label?: string; subitems?: { cfi: string; excerpt: SearchExcerpt }[] }
  export interface Renderer extends HTMLElement {
    /** Not there for a book with fixed pages. */
    setStyles?(css: string | [string, string]): void
    /** A book with fixed pages leaves `index` out. */
    getContents(): { doc: Document; index: number }[]
    goTo(target: { index: number; anchor?: unknown }): Promise<void>
    next(): Promise<void>
    prev(): Promise<void>
    nextSection?(): Promise<void>
    scrollToAnchor?(anchor: Range | Element, select?: boolean): Promise<void>
  }
  export interface Book { toc?: TocItem[]; pageList?: { label: string; href: string }[] | null; dir?: string; metadata?: { title?: unknown; language?: string | string[] }; sections?: { id?: unknown; mediaOverlay?: unknown }[]; rendition?: { layout?: string; spread?: string }; media?: { activeClass?: string }; loadText?(href: string): Promise<string | null>; loadBlob?(href: string): Promise<Blob>; resources?: { manifest?: { href: string; mediaType?: string }[] } }
  export function makeBook(file: File | Blob | string): Promise<Book>
  export class View extends HTMLElement {
    book: Book
    isFixedLayout: boolean
    resolveNavigation(target: string | number): { index: number; anchor?: unknown } | undefined
    /** Where each section starts, as a fraction of the book, plus the end. */
    getSectionFractions?(): number[]
    renderer: Renderer
    lastLocation: RelocateDetail | null
    open(book: File | Blob | string | Book): Promise<void>
    init(opts: { lastLocation?: string | null; showTextStart?: boolean }): Promise<void>
    close(): void
    goTo(target: string | number): Promise<unknown>
    goToFraction(f: number): Promise<void>
    goLeft(): Promise<void>
    goRight(): Promise<void>
    next(): Promise<void>
    prev(): Promise<void>
    getCFI(index: number, range: Range): string
    addAnnotation(a: { value: string; color?: string; style?: string }, remove?: boolean): Promise<unknown>
    deleteAnnotation(a: { value: string }): Promise<unknown>
    search(opts: { query: string; matchCase?: boolean; matchDiacritics?: boolean; matchWholeWords?: boolean }): AsyncGenerator<SearchResult>
    clearSearch(): void
  }
}

declare module 'foliate-js/overlayer.js' {
  export class Overlayer {
    static highlight(rects: unknown, options?: { color?: string }): SVGElement
    static underline(rects: unknown, options?: { color?: string }): SVGElement
    static squiggly(rects: unknown, options?: { color?: string }): SVGElement
    static strikethrough(rects: unknown, options?: { color?: string }): SVGElement
  }
}

declare module 'foliate-js/text-walker.js' {
  export const textWalker: unknown
}

declare module 'foliate-js/tts.js' {
  /** Turns a chapter into blocks of SSML with a mark before each sentence or word. */
  export class TTS {
    doc: Document
    constructor(doc: Document, textWalker: unknown, highlight: (range: Range) => void, granularity?: 'sentence' | 'word')
    start(): string | undefined
    resume(): string | undefined
    prev(paused?: boolean): string | undefined
    next(paused?: boolean): string | undefined
    from(range: Range): string | undefined
    setMark(mark: string): void
  }
}

declare module 'foliate-js/footnotes.js' {
  import type { View } from 'foliate-js/view.js'
  /** Shows the target of a note link as its own small view instead of jumping there. */
  export class FootnoteHandler extends EventTarget {
    detectFootnotes: boolean
    handle(book: unknown, e: Event): Promise<void> | undefined
  }
  export interface FootnoteRender {
    view: View
    href: string
    type: string | null
    hidden: boolean
  }
}
