import type { View } from 'foliate-js/view.js'

export interface Picture {
  href: string
  alt: string
  /** Its place in the book. */
  cfi: string
}

interface PictureSection {
  createDocument?(): Promise<Document>
  resolveHref?(href: string): string
}
export type PictureBook = { sections?: (PictureSection | null)[]; loadBlob?(href: string): Promise<Blob> | Blob }

export const hasPictureFiles = (view: View | null) => !!(view?.book as PictureBook | undefined)?.loadBlob

/** The pictures inside a book, each once, in the order they come. */
export async function* picturesOf(view: View): AsyncGenerator<Picture> {
  const seen = new Set<string>()
  for (const [index, section] of ((view.book as PictureBook).sections ?? []).entries()) {
    if (!section?.createDocument || !section.resolveHref) continue
    const doc = await section.createDocument().catch(() => null)
    for (const el of doc?.querySelectorAll('img, image') ?? []) {
      const src = el.getAttribute('src') ?? el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? el.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
      // Pictures from elsewhere on the web are not the book's own, and are never fetched.
      if (!src || /^([a-z][a-z\d+.-]*:|\/\/)/i.test(src)) continue
      const href = section.resolveHref(src)
      if (seen.has(href)) continue
      seen.add(href)
      const range = doc!.createRange()
      range.selectNode(el)
      yield { href, alt: (el.getAttribute('alt') ?? '').trim(), cfi: view.getCFI(index, range) }
    }
  }
}

const TYPES: Record<string, string> = { svg: 'image/svg+xml', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' }

/** The picture's file, told what kind it is: the book's archive doesn't say, and an SVG needs it. */
export async function pictureBlob(view: View, href: string): Promise<Blob> {
  const blob = await (view.book as PictureBook).loadBlob!(href)
  if (!blob) throw new Error(href)
  const type = TYPES[href.split('.').pop()!.toLowerCase()]
  return type ? new Blob([blob], { type }) : blob
}
