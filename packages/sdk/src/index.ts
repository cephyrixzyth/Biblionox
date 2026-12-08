/**
 * Biblionox plugin SDK: the manifest and extension points every integration uses.
 * Plugins load from the local plugins/ folder or from a repository URL.
 */

export const EXTENSION_POINTS = [
  'source',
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
  /** SDK major version the plugin targets. */
  sdk: number
  provides: ExtensionPoint[]
  permissions: Permission[]
  settings?: SettingsSchema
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
  return problems
}
