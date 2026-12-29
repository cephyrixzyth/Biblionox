/**
 * Types for the acquisition extension points: "indexer" finds releases, "download-client"
 * fetches them. Every call gets the connection's settings as its first argument, so one plugin
 * can serve several configured connections.
 */

export const PROTOCOLS = ['torrent', 'usenet', 'soulseek', 'direct'] as const
export type Protocol = (typeof PROTOCOLS)[number]

/** What kind of media a search is for. */
export type MediaKind = 'ebook' | 'audiobook' | 'comic'

export type ConnectionSettings = Record<string, unknown>

export interface SearchQuery {
  /** Free text, used when the indexer can't search by field. */
  term: string
  title?: string
  author?: string
  isbn?: string
  kind: MediaKind
  /** Set, with kind "ebook", when the search is for issues of a magazine. */
  magazine?: boolean
  /** Indexer category ids to search in, when the connection names them. */
  categories?: number[]
  limit?: number
}

/** One downloadable result from an indexer. */
export interface Release {
  /** Stable id for this release on this indexer; used by the blocklist. */
  guid: string
  title: string
  protocol: Protocol
  /** Link to a .torrent or .nzb file. */
  downloadUrl?: string
  magnet?: string
  infoHash?: string
  /** Page about the release, for people to look at. */
  infoUrl?: string
  size?: number
  seeders?: number
  leechers?: number
  grabs?: number
  /** ISO date the release was posted. */
  publishedAt?: string
  categories?: number[]
  /** Files in the release, when the indexer lists them (Soulseek does). */
  files?: { name: string; size?: number }[]
  /** Anything else the matching download client needs (for example a Soulseek user name). */
  extra?: Record<string, unknown>
}

export interface IndexerTestResult {
  ok: boolean
  message?: string
  /** Categories the indexer offers, when it says. */
  categories?: { id: number; name: string }[]
}

/** Extension point "indexer". */
export interface Indexer {
  search(settings: ConnectionSettings, query: SearchQuery): Promise<Release[]>
  /** Newest releases in the given kind, for the regular feed check. */
  recent(settings: ConnectionSettings, kind: MediaKind): Promise<Release[]>
  test(settings: ConnectionSettings): Promise<IndexerTestResult>
}

export interface AddRequest {
  release: Release
  /** Label or category the client files the download under. */
  category?: string
  /** Contents of the .torrent or .nzb file, base64, when the host fetched it already. */
  fileBase64?: string
}

export type DownloadState = 'queued' | 'downloading' | 'paused' | 'completed' | 'failed' | 'missing'

export interface DownloadStatus {
  /** The reference returned by add(). */
  ref: string
  state: DownloadState
  /** 0 to 1. */
  progress?: number
  /** Where the finished files are, as the download client sees the path. */
  outputPath?: string
  /** Still uploading to others after finishing. */
  seeding?: boolean
  message?: string
}

/** Extension point "download-client". */
export interface DownloadClient {
  /** Starts a download and returns the client's reference for it. */
  add(settings: ConnectionSettings, request: AddRequest): Promise<{ ref: string }>
  status(settings: ConnectionSettings, refs: string[]): Promise<DownloadStatus[]>
  remove(settings: ConnectionSettings, ref: string, deleteData: boolean): Promise<void>
  test(settings: ConnectionSettings): Promise<{ ok: boolean; message?: string }>
}
