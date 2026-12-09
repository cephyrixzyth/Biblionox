// Minimal types for the parts of foliate-js the reader uses.
declare module 'foliate-js/view.js' {
  export interface TocItem {
    label: string
    href: string
    subitems?: TocItem[]
  }
  export interface RelocateDetail {
    fraction: number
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
    setStyles(css: string | [string, string]): void
    getContents(): { doc: Document; index: number }[]
    next(): Promise<void>
    prev(): Promise<void>
  }
  export class View extends HTMLElement {
    book: { toc?: TocItem[]; metadata?: { title?: unknown } }
    renderer: Renderer
    lastLocation: RelocateDetail | null
    open(book: File | Blob | string): Promise<void>
    init(opts: { lastLocation?: string | null; showTextStart?: boolean }): Promise<void>
    close(): void
    goTo(target: string | number): Promise<unknown>
    goToFraction(f: number): Promise<void>
    goLeft(): Promise<void>
    goRight(): Promise<void>
    next(): Promise<void>
    prev(): Promise<void>
    getCFI(index: number, range: Range): string
    addAnnotation(a: { value: string; color?: string }, remove?: boolean): Promise<unknown>
    deleteAnnotation(a: { value: string }): Promise<unknown>
    search(opts: { query: string; matchCase?: boolean; matchDiacritics?: boolean; matchWholeWords?: boolean }): AsyncGenerator<SearchResult>
    clearSearch(): void
  }
}

declare module 'foliate-js/overlayer.js' {
  export class Overlayer {
    static highlight(rects: unknown, options?: { color?: string }): SVGElement
    static underline(rects: unknown, options?: { color?: string }): SVGElement
  }
}
