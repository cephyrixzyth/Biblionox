/** The kinds of file that can be added from a catalogue, by the type a catalogue gives them. */
export const EXT_OF_TYPE = {
  'application/epub+zip': 'epub',
  'application/kepub+zip': 'kepub',
  'application/pdf': 'pdf',
  'application/x-mobipocket-ebook': 'mobi',
  'application/vnd.amazon.ebook': 'azw3',
  'application/vnd.amazon.mobi8-ebook': 'azw3',
  'application/x-mobi8-ebook': 'azw3',
  'application/x-fictionbook+xml': 'fb2',
  'application/fb2+xml': 'fb2',
  'text/fb2+xml': 'fb2',
  'application/vnd.comicbook+zip': 'cbz',
  'application/x-cbz': 'cbz',
  'application/vnd.comicbook-rar': 'cbr',
  'application/x-cbr': 'cbr',
  'application/x-cb7': 'cb7',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4b',
  'audio/x-m4b': 'm4b',
  'text/plain': 'txt'
} as Record<string, CatalogueFormat>

export type CatalogueFormat = 'epub' | 'kepub' | 'pdf' | 'mobi' | 'azw3' | 'fb2' | 'cbz' | 'cbr' | 'cb7' | 'mp3' | 'm4b' | 'txt'
export const CATALOGUE_FORMATS: CatalogueFormat[] = ['epub', 'kepub', 'pdf', 'mobi', 'azw3', 'fb2', 'cbz', 'cbr', 'cb7', 'mp3', 'm4b', 'txt']

export const kindOf = (format: CatalogueFormat): 'ebook' | 'comic' | 'audiobook' => (['cbz', 'cbr', 'cb7'].includes(format) ? 'comic' : ['mp3', 'm4b'].includes(format) ? 'audiobook' : 'ebook')

/** Whether the start of a file is what its format begins with, so an error page isn't filed as a book. */
export function looksLike(format: CatalogueFormat, head: Buffer): boolean {
  const at = (s: string, from = 0) => head.subarray(from, from + s.length).toString('latin1') === s
  const start = head.toString('utf8').trimStart().toLowerCase()
  switch (format) {
    case 'epub':
    case 'kepub':
    case 'cbz':
      return at('PK\u0003\u0004')
    case 'pdf':
      return head.toString('latin1').includes('%PDF-')
    case 'mobi':
    case 'azw3':
      return at('BOOKMOBI', 60)
    case 'cbr':
      // Many files called .cbr are ZIPs inside, and open all the same.
      return at('Rar!') || at('PK\u0003\u0004')
    case 'cb7':
      return at('7z')
    case 'fb2':
      return start.startsWith('<?xml') || start.includes('<fictionbook')
    case 'm4b':
      return at('ftyp', 4)
    default:
      return !start.startsWith('<!doctype html') && !start.startsWith('<html')
  }
}
