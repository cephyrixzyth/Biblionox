/** Which archive entries a converted CBZ keeps, and under what name. Shared by the conversion worker and tests. */

const PAGE = /\.(jpe?g|png|gif|webp|avif|bmp|jxl)$/i

export interface KeptEntry {
  /** Forward slashes, no leading slash. */
  name: string
  kind: 'page' | 'info'
}

/** Images become pages and a top-level ComicInfo.xml is kept; thumbnails' folders, dotfiles and anything else are dropped. */
export function keepEntry(raw: string): KeptEntry | null {
  const name = raw.replace(/\\/g, '/').replace(/^\/+/, '')
  const parts = name.split('/')
  if (parts.some((p) => p === '__MACOSX' || p === '..' || p.startsWith('.'))) return null
  const base = parts[parts.length - 1]
  if (/^comicinfo\.xml$/i.test(base)) return parts.length === 1 ? { name: 'ComicInfo.xml', kind: 'info' } : null
  return PAGE.test(base) ? { name, kind: 'page' } : null
}
