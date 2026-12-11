import type { BiblionoxClient, ReaderFontInfo } from '@biblionox/api-client'

export interface LoadedFont extends ReaderFontInfo {
  url: string
}

const FORMAT: Record<string, string> = { woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype' }
let cache: Promise<LoadedFont[]> | null = null

/** The person's uploaded fonts, fetched once per visit and kept as local URLs the book pages can use. */
export function loadFonts(client: BiblionoxClient): Promise<LoadedFont[]> {
  cache ??= client
    .fonts()
    .then(({ fonts }) => Promise.all(fonts.map(async (f) => ({ ...f, url: URL.createObjectURL(await client.fontFile(f.id)) }))))
    .catch(() => [])
  return cache
}

/** Call after adding or removing a font. */
export function forgetFonts() {
  void cache?.then((list) => list.forEach((f) => URL.revokeObjectURL(f.url)))
  cache = null
}

export function fontFaceCss(fonts: LoadedFont[]): string {
  return fonts.map((f) => `@font-face { font-family: "${f.family.replace(/"/g, '')}"; src: url("${f.url}") format("${FORMAT[f.format] ?? f.format}"); font-display: swap; }`).join('\n')
}
