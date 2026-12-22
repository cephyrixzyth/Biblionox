import path from 'node:path'
import type { Format } from '../model/index.js'

// The one list of file types: which extensions are books, comics and audio, and what type each
// is served as. Scans, the inbox, imports and the file routes all read it from here; before,
// each kept its own copy and they had drifted apart.

/** Extensions without the dot, lower case. */
export const AUDIO_EXT = ['mp3', 'm4b', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wav', 'wma', 'aiff', 'webm', 'mka']
export const COMIC_EXT = ['cbz', 'cbr', 'cb7', 'cbt']
export const EBOOK_EXT = ['epub', 'kepub', 'pdf', 'mobi', 'azw3', 'fb2', 'txt']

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
