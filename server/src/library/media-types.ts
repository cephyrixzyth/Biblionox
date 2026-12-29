import path from 'node:path'
import type { Format } from '../model/index.js'

// The one list of file types: which extensions are books, comics and audio, and what type each
// is served as. Scans, the inbox, imports and the file routes all read it from here; before,
// each kept its own copy and they had drifted apart.

/** Extensions without the dot, lower case. */
export const AUDIO_EXT = ['mp3', 'm4b', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wav', 'wma', 'aiff', 'webm', 'mka']
export const COMIC_EXT = ['cbz', 'cbr', 'cb7', 'cbt']
/** Documents the readers open as an EPUB the server makes from them (see documents/). */
export const DOCUMENT_EXT = ['txt', 'md', 'html', 'htm', 'xhtml', 'docx', 'odt', 'rtf']
export const EBOOK_EXT = ['epub', 'kepub', 'pdf', 'mobi', 'azw3', 'fb2', ...DOCUMENT_EXT]

/** Audio files ffmpeg can write tags and a cover into. */
export const TAGGED_AUDIO = new Set(['mp3', 'm4b', 'm4a', 'mp4', 'aac', 'flac', 'ogg', 'opus'])

export const MIME_TYPES: Record<string, string> = {
  epub: 'application/epub+zip',
  kepub: 'application/epub+zip',
  pdf: 'application/pdf',
  mobi: 'application/x-mobipocket-ebook',
  azw3: 'application/vnd.amazon.ebook',
  fb2: 'application/x-fictionbook+xml',
  txt: 'text/plain',
  md: 'text/markdown',
  html: 'text/html',
  htm: 'text/html',
  xhtml: 'application/xhtml+xml',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  cbz: 'application/vnd.comicbook+zip',
  cbr: 'application/vnd.comicbook-rar',
  cb7: 'application/x-cb7',
  cbt: 'application/x-cbt',
  mp3: 'audio/mpeg',
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  // Opus files are Ogg files; browsers play them as audio/ogg.
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  wma: 'audio/x-ms-wma',
  aiff: 'audio/aiff',
  webm: 'audio/webm',
  mka: 'audio/x-matroska'
}

/** A file's extension without the dot, lower case. */
export const extensionOf = (file: string) => path.extname(file).slice(1).toLowerCase()

/** The type a file is served as, by its extension; undefined when it isn't one the library knows. */
export const mimeOf = (file: string): string | undefined => MIME_TYPES[extensionOf(file)]

/** What kind of book a file is by its extension alone, where that is clear (a PDF is taken for an ebook). */
export function formatOfFile(file: string): Format | null {
  const ext = extensionOf(file)
  return AUDIO_EXT.includes(ext) ? 'audiobook' : COMIC_EXT.includes(ext) ? 'comic' : EBOOK_EXT.includes(ext) ? 'ebook' : null
}

const NOTES = /^(read[ _-]?me|licen[cs]e|copying|changelog|contributing|index|credits|about|info|metadata|desc(ription)?|contents?)$/i

/**
 * Whether a document is only something kept with a book: a read-me, or a page or note in the
 * same folder as an audiobook or a book in a format of its own. `others` are the files beside it.
 */
export function keptWithBook(name: string, others: string[]): boolean {
  const ext = extensionOf(name)
  if (!DOCUMENT_EXT.includes(ext)) return false
  if (NOTES.test(path.basename(name, path.extname(name)))) return true
  const besides = others.map(extensionOf)
  if (besides.some((e) => AUDIO_EXT.includes(e))) return true
  return ['md', 'html', 'htm', 'xhtml'].includes(ext) && besides.some((e) => (EBOOK_EXT.includes(e) && !DOCUMENT_EXT.includes(e)) || COMIC_EXT.includes(e))
}
