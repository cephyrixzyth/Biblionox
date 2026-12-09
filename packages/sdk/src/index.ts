/**
 * Biblionox plugin SDK: the manifest and extension points every integration uses.
 * Plugins load from the local plugins/ folder or from a repository URL.
 */
import { PROTOCOLS, type Protocol } from './acquisition.js'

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
  'ui-slot'
] as const
export type ExtensionPoint = (typeof EXTENSION_POINTS)[number]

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
  /** How sure the provider is that this is the book asked for, 0 to 1. */
  confidence?: number
}

export interface MetadataQuery {
  title?: string
  author?: string
  isbn?: string
  asin?: string
  kind?: 'book' | 'audiobook' | 'comic'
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
  'ui-slot': ['render']
}
export * from './readalong.js'
export * from './acquisition.js'
export * from './store.js'
export * from './source.js'
