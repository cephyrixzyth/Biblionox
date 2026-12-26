/** Page layout and image helpers for the comic reader. Pure functions, so they can be tested. */

export type ComicLayout = 'single' | 'double' | 'shifted' | 'webtoon'

const IMAGE = /\.(jpe?g|png|gif|webp|avif|bmp)$/i

/** Image entries of an archive in reading order: natural sort, so "page 2" comes before "page 10". */
export function pageNames(names: string[]): string[] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  return names
    .filter((n) => IMAGE.test(n) && !n.split('/').some((part) => part.startsWith('.') || part === '__MACOSX'))
    .sort(collator.compare)
}

/**
 * Groups page indexes into what's shown at once. Wide pages (already a spread) always stand alone.
 * "shifted" shows the cover alone so the following pairs line up with printed spreads.
 * Spreads are in reading order; the reader flips them for right-to-left display.
 */
export function spreads(count: number, layout: ComicLayout, wide: ReadonlySet<number> = new Set()): number[][] {
  if (layout === 'single' || layout === 'webtoon') return Array.from({ length: count }, (_, i) => [i])
  const out: number[][] = []
  let i = 0
  if (layout === 'shifted' && count > 0) out.push([i++])
  while (i < count) {
    if (wide.has(i) || i + 1 >= count || wide.has(i + 1)) out.push([i++])
    else {
      out.push([i, i + 1])
      i += 2
    }
  }
  return out
}

/** Which spread holds a page. */
export function spreadOf(groups: number[][], page: number): number {
  const at = groups.findIndex((g) => g.includes(page))
  return at < 0 ? 0 : at
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Finds the content box inside plain borders (white or black margins from scans).
 * A row or column counts as border when all its pixels are within `tolerance` of the corner colour.
 * Never trims more than `maxTrim` of either dimension, so pages that are mostly blank stay whole.
 */
export function contentBox(data: Uint8ClampedArray, width: number, height: number, tolerance = 24, maxTrim = 0.2): Box {
  const px = (x: number, y: number) => (y * width + x) * 4
  const r0 = data[0]
  const g0 = data[1]
  const b0 = data[2]
  const plain = (x: number, y: number) => {
    const i = px(x, y)
    return Math.abs(data[i] - r0) <= tolerance && Math.abs(data[i + 1] - g0) <= tolerance && Math.abs(data[i + 2] - b0) <= tolerance
  }
  const rowPlain = (y: number) => {
    for (let x = 0; x < width; x++) if (!plain(x, y)) return false
    return true
  }
  const colPlain = (x: number, top: number, bottom: number) => {
    for (let y = top; y <= bottom; y++) if (!plain(x, y)) return false
    return true
  }
  const maxY = Math.floor(height * maxTrim)
  const maxX = Math.floor(width * maxTrim)
  let top = 0
  while (top < maxY && rowPlain(top)) top++
  let bottom = height - 1
  while (height - 1 - bottom < maxY && bottom > top && rowPlain(bottom)) bottom--
  let left = 0
  while (left < maxX && colPlain(left, top, bottom)) left++
  let right = width - 1
  while (width - 1 - right < maxX && right > left && colPlain(right, top, bottom)) right--
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/** Fraction read, from a spread index; the last spread counts as finished. */
export function fractionOf(spread: number, total: number): number {
  if (total <= 1) return 1
  return Math.min(1, spread / (total - 1))
}

/** Whether closing here counts the book as read: in its last tenth, with only a few pages left (end matter, adverts). */
export function nearEnd(lastShown: number, total: number): boolean {
  return total > 0 && lastShown + 1 >= total * 0.9 && total - lastShown - 1 <= 5
}

export type ComicFit = 'screen' | 'width' | 'height' | 'original'

export interface Size {
  width: number
  height: number
}

export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 5
export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))

/** How big to draw each page of a spread in a box of this size; the pages sit side by side. */
export function pageSizes(natural: Size[], fit: ComicFit, box: Size, zoom: number): Size[] {
  const slot = box.width / Math.max(1, natural.length)
  return natural.map((page) => {
    const across = slot / page.width
    const down = box.height / page.height
    const scale = (fit === 'width' ? across : fit === 'height' ? down : fit === 'original' ? 1 : Math.min(1, across, down)) * zoom
    return { width: Math.round(page.width * scale), height: Math.round(page.height * scale) }
  })
}
