/**
 * Biblionox plugin SDK: the manifest and extension points every integration uses.
 * Plugins load from the local plugins/ folder or from a repository URL.
 */
import { PROTOCOLS, type Protocol } from './acquisition.js'
import type { TrackerFeatures } from './tracker.js'
import { DISCOVERY_SHELVES, type DiscoveryShelf } from './discovery.js'

export const EXTENSION_POINTS = [
  'source',
  'indexer',
  'download-client',
  'store',
  'metadata-provider',
  'library-type',
  'device-sync',
  'notifier',
  'converter',
  'ui-slot',
  'tracker',
  'discovery'
] as const
export type ExtensionPoint = (typeof EXTENSION_POINTS)[number]

/**
 * What a plugin needs, shown to the admin before it is turned on. A plugin from the plugins
 * folder or a URL runs in its own process and is held to what was granted:
 *   - network: without it no connection can be opened (fetch, sockets, http, dns);
 *   - files:read / files:write: without them only the plugin's own folder can be read, and
 *     nothing written;
 *   - starting programs, worker threads and native add-ons is never possible, and the server's
 *     environment variables are not passed in.
 * The other permissions say what the plugin means to do through the host. The limits rest on
 * Node's permission model: a guard against overreach, not proof against hostile code.
 */
export const PERMISSIONS = [
  'network',
  'library:read',
  'library:write',
  'files:read',
  'files:write',
  'jobs',
  'secrets'
] as const
export type Permission = (typeof PERMISSIONS)[number]

/** JSON Schema subset used to render a plugin's settings form. */
export interface SettingsSchema {
  type: 'object'
  properties: Record<string, { type: 'string' | 'number' | 'boolean'; title?: string; secret?: boolean; default?: unknown }>
  required?: string[]
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  /** Entry module, relative to the manifest. Defaults to index.js. */
  main?: string
  /** Optional sha256 of the entry module; checked when installing from a URL. */
  sha256?: string
  description?: string
  /** SDK major version the plugin targets. */
  sdk: number
  provides: ExtensionPoint[]
  permissions: Permission[]
  settings?: SettingsSchema
  /**
   * Indexers and download clients can be added more than once (two trackers, two clients).
   * This schema describes the settings of one such connection; the host stores them and
   * passes them as the first argument of every call.
   */
  connectionSettings?: SettingsSchema
  /** Transfer protocols an indexer finds or a download client handles. */
  protocols?: Protocol[]
  /** What a tracker plugin can do. Required when provides includes 'tracker'. */
  tracker?: TrackerFeatures
  /** Kinds of book a metadata provider describes; absent means every kind. */
  metadataKinds?: MetadataKind[]
  /** Home page rows a discovery plugin fills. Required when provides includes 'discovery'. */
  discoveryShelves?: DiscoveryShelf[]
  homepage?: string
}

export interface PluginApi {
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
  register<T>(point: ExtensionPoint, implementation: T): void
  settings(): Record<string, unknown>
}

export interface Plugin {
  register(api: PluginApi): void | Promise<void>
}

export const SDK_VERSION = 1

/** Returns a list of problems; an empty list means the manifest is valid. */
export function validateManifest(m: Partial<PluginManifest>): string[] {
  const problems: string[] = []
  if (!m.id || !/^[a-z0-9][a-z0-9.-]*$/.test(m.id)) problems.push('id must be lowercase letters, digits, dots or dashes')
  if (!m.name) problems.push('name is required')
  if (!m.version || !/^\d+\.\d+\.\d+/.test(m.version)) problems.push('version must be semver')
  if (m.sdk !== SDK_VERSION) problems.push(`sdk must be ${SDK_VERSION}`)
  if (!m.provides?.length) problems.push('provides must list at least one extension point')
  for (const p of m.provides ?? []) if (!EXTENSION_POINTS.includes(p)) problems.push(`unknown extension point: ${p}`)
  for (const p of m.permissions ?? []) if (!PERMISSIONS.includes(p)) problems.push(`unknown permission: ${p}`)
  for (const p of m.protocols ?? []) if (!PROTOCOLS.includes(p)) problems.push(`unknown protocol: ${p}`)
  if ((m.provides?.includes('indexer') || m.provides?.includes('download-client')) && !m.protocols?.length)
    problems.push('indexers and download clients must list their protocols')
  if (m.provides?.includes('tracker') && !m.tracker?.kinds?.length) problems.push('trackers must list the kinds of book they track')
  if (m.provides?.includes('discovery') && !m.discoveryShelves?.length) problems.push('discovery plugins must list the shelves they fill')
  for (const s of m.discoveryShelves ?? []) if (!DISCOVERY_SHELVES.includes(s)) problems.push(`unknown discovery shelf: ${s}`)
  return problems
}

/** A book as a metadata provider describes it. */
export interface MetadataCandidate {
  title: string
  subtitle?: string
  authors?: string[]
  narrators?: string[]
  description?: string
  publisher?: string
  publishedDate?: string
  language?: string
  isbn?: string
  asin?: string
  series?: { name: string; position?: string }[]
  subjects?: string[]
  coverUrl?: string
  externalIds?: Record<string, string>
  /** Audiobook running time. */
  durationSec?: number
  /** Audiobook chapters, in order. */
  chapters?: { title: string; startSec: number; durationSec?: number }[]
  pageCount?: number
  /** Comics: issue or chapter number, and the volume (year or number) of the run. */
  issueNumber?: string
  volume?: string
  /** Comics and manga: writer, artist and other credits by role. */
  credits?: { name: string; role: string }[]
  genres?: string[]
  ageRating?: string
  /** Dewey Decimal and Library of Congress numbers. */
  ddc?: string
  lcc?: string
  /** True for right-to-left manga. */
  rightToLeft?: boolean
  /** How sure the provider is that this is the book asked for, 0 to 1. */
  confidence?: number
}

export type MetadataKind = 'book' | 'audiobook' | 'comic' | 'manga'

export interface MetadataQuery {
  title?: string
  author?: string
  isbn?: string
  asin?: string
  kind?: MetadataKind
  /** Comics and manga: the series, and the issue or chapter wanted (absent for the series itself). */
  series?: string
  issue?: string
  year?: string
}

/** Extension point "metadata-provider". */
export interface MetadataProvider {
  search(query: MetadataQuery): Promise<MetadataCandidate[]>
}

/** Extension point "notifier". */
export interface Notifier {
  notify(message: { title: string; body: string; level?: 'info' | 'warning' | 'error' }): Promise<void>
}

/** Every extension point and the methods the host may call on it. */
export const EXTENSION_METHODS: Record<ExtensionPoint, string[]> = {
  source: ['catalogues', 'browse', 'series', 'chapters', 'pages', 'test', 'image', 'extensions', 'manageExtension'],
  indexer: ['search', 'recent', 'test'],
  'download-client': ['add', 'status', 'remove', 'test'],
  store: ['regions', 'begin', 'finish', 'library', 'download', 'signOut', 'test'],
  'metadata-provider': ['search'],
  'library-type': ['classify', 'group'],
  'device-sync': ['handle'],
  notifier: ['notify'],
  converter: ['convert'],
  'ui-slot': ['render'],
  tracker: ['begin', 'finish', 'test', 'search', 'library', 'update', 'pushHighlights'],
  discovery: ['items', 'test']
}
export * from './readalong.js'
export * from './discovery.js'
export * from './acquisition.js'
export * from './store.js'
export * from './source.js'
export * from './tracker.js'
