export const LIBRARY_TYPES = ['books', 'audiobooks', 'comics', 'manga', 'podcasts', 'physical', 'periodicals'] as const
export type LibraryType = (typeof LIBRARY_TYPES)[number]

export const FORMATS = ['ebook', 'audiobook', 'comic', 'physical'] as const
export type Format = (typeof FORMATS)[number]

export const HOLDING_KINDS = ['local', 'store', 'physical'] as const
export type HoldingKind = (typeof HOLDING_KINDS)[number]

export const STORES = ['audible', 'kobo', 'kindle', 'libby', 'apple-books', 'libro-fm', 'other'] as const

export const CONTRIBUTOR_ROLES = ['author', 'narrator', 'translator', 'illustrator', 'editor', 'writer', 'artist', 'colorist', 'letterer'] as const
export type ContributorRole = (typeof CONTRIBUTOR_ROLES)[number]

export const SERIES_KINDS = ['series', 'arc', 'reading-list', 'periodical'] as const

export const LINK_TYPES = ['translation', 'narration', 'dramatisation', 'adaptation'] as const

export const MONITOR_STATUSES = ['wanted', 'missing', 'upcoming', 'available', 'ignored'] as const

export const METADATA_ENTITIES = ['work', 'edition', 'series', 'contributor'] as const
export type MetadataEntity = (typeof METADATA_ENTITIES)[number]

/** Which edition formats each library type holds. */
export const LIBRARY_FORMATS: Record<LibraryType, Format[]> = {
  books: ['ebook', 'audiobook'],
  audiobooks: ['audiobook'],
  comics: ['comic'],
  manga: ['comic'],
  podcasts: ['audiobook'],
  physical: ['physical'],
  periodicals: ['ebook']
}
