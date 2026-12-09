/**
 * Types for the "source" extension point: places to browse and download comics and manga
 * chapter by chapter. One plugin can offer several catalogues (an extension host offers one per
 * installed extension). Like indexers, a source plugin can be added more than once; every call
 * gets that connection's settings as its first argument.
 *
 * The server owns everything after the page list: it downloads the page images, packs them into
 * a CBZ with a ComicInfo.xml, files the chapter and keeps track of what is new.
 */
import type { ConnectionSettings } from './acquisition.js'

/** One browsable catalogue inside a source. */
export interface SourceCatalogue {
  /** Stable id within the connection. */
  id: string
  name: string
  /** Language code such as "en", or "all" when the catalogue mixes languages. */
  lang?: string
  /** Adult content. The server hides these unless an admin allows them. */
  nsfw?: boolean
  /** Whether browse() accepts mode "latest". */
  supportsLatest?: boolean
  iconUrl?: string
}

export type SeriesStatus = 'ongoing' | 'completed' | 'hiatus' | 'cancelled' | 'unknown'

/** A series as a catalogue describes it. */
export interface SourceSeries {
  /** Stable id of the series within its catalogue, handed back to chapters(). */
  key: string
  title: string
  coverUrl?: string
  authors?: string[]
  artists?: string[]
  description?: string
  genres?: string[]
  status?: SeriesStatus
  /** Page about the series, for people to open. */
  url?: string
}

/** One chapter (or issue) of a series. */
export interface SourceChapter {
  /** Stable id of the chapter within its catalogue, handed back to pages(). */
  key: string
  /** The name as the catalogue shows it, such as "Vol. 2 Ch. 14.5 - The Bridge". */
  name: string
  /** Chapter number when known. Use a decimal for split chapters (14.5). */
  number?: number
  volume?: string
  /** Group that made this release (translators, scanners). */
  scanlator?: string
  /** ISO date and time the catalogue says it was published. */
  uploadedAt?: string
  url?: string
  pageCount?: number
}

/**
 * Where to get one page image. Either a URL the server fetches (with the headers given), or the
 * image itself when the plugin has it already.
 */
export type PageImage = { url: string; headers?: Record<string, string> } | { dataBase64: string; mime: string }

export interface BrowseQuery {
  catalogue: string
  mode: 'popular' | 'latest' | 'search'
  /** Search words, for mode "search". */
  query?: string
  /** Starts at 1. */
  page: number
}

export interface BrowsePage {
  items: SourceSeries[]
  hasMore: boolean
}

/**
 * A package that adds catalogues to a source, for sources that host extensions. Extensions come
 * from repositories the server admin adds; the server never suggests any.
 */
export interface SourceExtension {
  id: string
  name: string
  lang?: string
  version?: string
  installed: boolean
  hasUpdate?: boolean
  /** Installed, but no longer offered by any repository. */
  obsolete?: boolean
  nsfw?: boolean
  iconUrl?: string
}

export type ExtensionAction = 'install' | 'update' | 'uninstall'

/** Extension point "source". */
export interface Source {
  catalogues(settings: ConnectionSettings): Promise<SourceCatalogue[]>
  browse(settings: ConnectionSettings, query: BrowseQuery): Promise<BrowsePage>
  /** Full details of one series. */
  series(settings: ConnectionSettings, catalogue: string, key: string): Promise<SourceSeries>
  /** Every chapter of the series, in any order. */
  chapters(settings: ConnectionSettings, catalogue: string, seriesKey: string): Promise<SourceChapter[]>
  /** The pages of one chapter, in reading order. */
  pages(settings: ConnectionSettings, catalogue: string, chapterKey: string): Promise<PageImage[]>
  test(settings: ConnectionSettings): Promise<{ ok: boolean; message?: string }>
  /**
   * Fetches an image the plugin listed (a cover), for sources whose images need the plugin's own
   * sign-in. Without it, the server fetches cover addresses as they are.
   */
  image?(settings: ConnectionSettings, url: string): Promise<{ dataBase64: string; mime: string }>
  /** Sources that host extensions: what is available and installed. */
  extensions?(settings: ConnectionSettings): Promise<SourceExtension[]>
  manageExtension?(settings: ConnectionSettings, id: string, action: ExtensionAction): Promise<SourceExtension | null>
}
