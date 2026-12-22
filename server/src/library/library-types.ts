import path from 'node:path'
import type { Format, LibraryType } from '../model/index.js'

const AUDIO = ['.mp3', '.m4b', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.wav', '.wma', '.aiff', '.webm', '.mka']
const EBOOK = ['.epub', '.kepub', '.pdf', '.mobi', '.azw3', '.fb2', '.cbz', '.txt']
const COMIC = ['.cbz', '.cbr', '.cb7', '.cbt', '.pdf', '.epub']
const SIDECAR = ['.opf', '.nfo', '.json', '.xml', '.jpg', '.jpeg', '.png', '.webp']

export interface LibraryTypeRules {
  /** Extensions of the media files this library type scans, by edition format. */
  formats: Partial<Record<Format, string[]>>
  /** Files read for metadata or covers, never shown as media. */
  sidecars: string[]
  /** How folders map to works: one folder per work, or one file per issue or chapter. */
  grouping: 'folder-per-work' | 'file-per-issue' | 'none'
  description: string
}

export const LIBRARY_RULES: Record<LibraryType, LibraryTypeRules> = {
  books: {
    formats: { audiobook: AUDIO, ebook: EBOOK.filter((e) => e !== '.cbz') },
    sidecars: SIDECAR,
    grouping: 'folder-per-work',
    description: 'Ebooks and audiobooks. Author/Series/Title folders; one folder per book.'
  },
  audiobooks: {
    formats: { audiobook: AUDIO },
    sidecars: SIDECAR,
    grouping: 'folder-per-work',
    description: 'Audiobooks only. Author/Series/Title folders; all audio in a folder is one book.'
  },
  comics: {
    formats: { comic: COMIC },
    sidecars: [...SIDECAR, 'ComicInfo.xml'],
    grouping: 'file-per-issue',
    description: 'Comics. Publisher/Series (Year)/issue files; ComicInfo.xml read and written.'
  },
  manga: {
    formats: { comic: COMIC },
    sidecars: [...SIDECAR, 'ComicInfo.xml'],
    grouping: 'file-per-issue',
    description: 'Manga. Series/volume or chapter files; right-to-left reading by default.'
  },
  podcasts: {
    formats: { audiobook: AUDIO },
    sidecars: SIDECAR,
    grouping: 'folder-per-work',
    description: 'Podcasts. One folder per show; each file is an episode.'
  },
  physical: {
    formats: {},
    sidecars: [],
    grouping: 'none',
    description: 'Physical books. No folders; added by barcode, ISBN search or by hand.'
  },
  periodicals: {
    formats: { ebook: ['.pdf', '.epub'] },
    sidecars: SIDECAR,
    grouping: 'file-per-issue',
    description: 'Magazines and serials. Put each PDF or EPUB under its publication folder and start its name with YYYY-MM-DD.'
  }
}

/**
 * Names scans pass over: hidden folders (".git", ".biblionox-trash", ".Trash-1000") and macOS's
 * "._" companion files. A title can start with dots too, so these are kept: a name that starts
 * with two dots ("...And Then There Were None"), a folder name with a space in it
 * (".hack Sign"), and any media file that isn't a "._" companion.
 */
export function hiddenName(name: string, isDirectory: boolean): boolean {
  if (!name.startsWith('.') || name.startsWith('..')) return false
  return isDirectory ? !/\s/.test(name) : name.startsWith('._') || name === '.DS_Store'
}

export type FileRole = { kind: 'media'; format: Format } | { kind: 'sidecar' } | { kind: 'ignored' }

/** What a file is in a library of the given type. */
export function classifyFile(type: LibraryType, filePath: string): FileRole {
  const rules = LIBRARY_RULES[type]
  const base = path.basename(filePath)
  if (hiddenName(base, false)) return { kind: 'ignored' }
  const ext = path.extname(base).toLowerCase()
  for (const [format, exts] of Object.entries(rules.formats) as [Format, string[]][]) {
    if (exts.includes(ext)) return { kind: 'media', format }
  }
  if (rules.sidecars.includes(base) || rules.sidecars.includes(ext)) return { kind: 'sidecar' }
  return { kind: 'ignored' }
}
