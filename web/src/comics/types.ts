import type { RadarJson } from './strings'

export interface SettingsSchema {
  properties: Record<string, { type: 'string' | 'number' | 'boolean'; title?: string; secret?: boolean; default?: unknown }>
  required?: string[]
}

export interface SourceType {
  pluginId: string
  name: string
  description: string
  settings: SettingsSchema
  enabled: boolean
}

export interface SourceConn {
  id: string
  name: string
  pluginId: string
  pluginName: string
  settings: Record<string, unknown>
  enabled: boolean
  priority: number
  allowNsfw: boolean
  lastError: string | null
}

export interface Catalogue {
  id: string
  name: string
  lang?: string
  nsfw?: boolean
  supportsLatest?: boolean
  iconUrl?: string | null
}

export interface SeriesItem {
  key: string
  title: string
  coverUrl: string | null
  authors?: string[]
  artists?: string[]
  description?: string
  genres?: string[]
  status?: string
  url?: string
  followId?: string | null
}

export interface Extension {
  id: string
  name: string
  lang?: string
  version?: string
  installed: boolean
  hasUpdate?: boolean
  obsolete?: boolean
  nsfw?: boolean
  iconUrl?: string | null
}

export interface GroupPrefs {
  prefer?: string[]
  block?: string[]
  patienceDays?: number
}

export type Monitor = 'all' | 'new' | 'none'

export interface Follow {
  id: string
  connectionId: string
  sourceName: string
  catalogueId: string
  seriesKey: string
  title: string
  info: { coverUrl?: string | null; authors?: string[]; artists?: string[]; description?: string; genres?: string[]; status?: string; url?: string; lang?: string; catalogueName?: string }
  libraryId: string | null
  monitor: Monitor
  groups: GroupPrefs
  smartChecks: boolean
  lastCheckedAt: string | null
  nextCheckAt: string | null
  lastError: string | null
  counts: Record<string, number>
  radar: RadarJson
}

export type ChapterStatus = 'new' | 'wanted' | 'waiting' | 'queued' | 'downloading' | 'downloaded' | 'failed' | 'skipped' | 'ignored'

export interface Chapter {
  id: string
  followId: string
  key: string
  name: string
  number: number | null
  numberText: string | null
  volume: string | null
  scanlator: string | null
  uploadedAt: string | null
  foundAt: string
  status: ChapterStatus
  reason: string | null
  error: string | null
  pageCount: number | null
  workId: string | null
  holdingId: string | null
}

export interface LibraryRef {
  id: string
  name: string
  type: string
}
