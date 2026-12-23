import type { ConnectionSettings, ExtensionAction, PluginManifest, Source, SourceCatalogue, SourceExtension } from '@biblionox/sdk'
import { manifestOf } from '../acquisition/connections.js'
import { maskSettings, openSettings, sealSettings } from '../acquisition/secrets.js'
import { PluginRecord, SourceConnection } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'

type SourceMethod = keyof Source

/** Plugins that can back a source connection. */
export async function sourceTypes() {
  const recs = await PluginRecord.findAll({ order: [['id', 'ASC']] })
  return recs
    .map((r) => ({ rec: r, manifest: r.get('manifest') as PluginManifest }))
    .filter(({ manifest }) => manifest.provides.includes('source'))
    .map(({ rec, manifest }) => ({
      pluginId: rec.get('id') as string,
      name: manifest.name,
      description: manifest.description ?? '',
      settings: manifest.connectionSettings ?? { type: 'object' as const, properties: {} },
      enabled: rec.get('enabled') as boolean
    }))
}

export async function sourceJson(c: SourceConnection) {
  const manifest = await manifestOf(c.get('pluginId') as string)
  return {
    id: c.get('id') as string,
    name: c.get('name') as string,
    pluginId: c.get('pluginId') as string,
    pluginName: manifest?.name ?? (c.get('pluginId') as string),
    settings: maskSettings(manifest?.connectionSettings, c.get('settings') as Record<string, unknown>),
    enabled: c.get('enabled') as boolean,
    priority: c.get('priority') as number,
    allowNsfw: c.get('allowNsfw') as boolean,
    lastError: (c.get('lastError') as string | null) ?? null,
    failingSince: (c.get('failingSince') as Date | null) ?? null
  }
}

export interface SourceInput {
  name?: string
  pluginId?: string
  settings?: Record<string, unknown>
  enabled?: boolean
  priority?: number
  allowNsfw?: boolean
}

export async function saveSource(input: SourceInput, id?: string) {
  const existing = id ? await SourceConnection.findByPk(id) : null
  if (id && !existing) throw new Error('Source not found')
  const pluginId = existing ? (existing.get('pluginId') as string) : input.pluginId
  if (!pluginId) throw new Error('Choose what kind of source this is')
  const manifest = await manifestOf(pluginId)
  if (!manifest?.provides.includes('source')) throw new Error(`${pluginId} is not a source plugin`)
  const name = input.name?.trim() || (existing?.get('name') as string | undefined) || manifest.name
  const stored = (existing?.get('settings') as Record<string, unknown>) ?? {}
  const settings = existing && !input.settings ? stored : await sealSettings(manifest.connectionSettings, input.settings ?? {}, stored)
  const fields: Record<string, unknown> = { name, pluginId, settings }
  for (const k of ['enabled', 'priority', 'allowNsfw'] as const) if (input[k] !== undefined) fields[k] = input[k]
  if (fields.priority !== undefined && !(Number.isInteger(fields.priority) && (fields.priority as number) >= 0)) throw new Error('Priority must be a whole number')
  if (existing) {
    existing.set(fields)
    await existing.save()
    return existing
  }
  return SourceConnection.create(fields)
}

async function liveSettings(c: SourceConnection): Promise<ConnectionSettings> {
  const manifest = await manifestOf(c.get('pluginId') as string)
  return openSettings(manifest?.connectionSettings, c.get('settings') as Record<string, unknown>)
}

export class SourceError extends Error {}

/**
 * Calls the source plugin with the connection's settings. A failure is remembered on the
 * connection (and cleared by the next success), so the sources page can show what is broken.
 */
export async function callSource<T>(host: PluginHost, c: SourceConnection, method: SourceMethod, ...args: unknown[]): Promise<T> {
  if (!c.get('enabled')) throw new SourceError(`${c.get('name')} is switched off`)
  try {
    // A source answers through another site, which can take minutes; the plugin keeps its own, shorter limits.
    const result = await host.invoke<T>(c.get('pluginId') as string, 'source', method, [await liveSettings(c), ...args], method === 'manageExtension' ? 310_000 : 130_000)
    if (c.get('lastError') || c.get('failingSince')) {
      c.set({ lastError: null, failingSince: null })
      await c.save()
    }
    return result
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // An optional method the plugin leaves out is not a failure of the source.
    if (/does not implement/.test(message)) throw new SourceError(message)
    c.set({ lastError: `${method}: ${message}`.slice(0, 2000), failingSince: (c.get('failingSince') as Date | null) ?? new Date() })
    await c.save()
    throw new SourceError(message)
  }
}

export async function testSource(host: PluginHost, c: SourceConnection) {
  try {
    return await callSource<{ ok: boolean; message?: string }>(host, c, 'test')
  } catch (err) {
    return { ok: false, message: (err as Error).message }
  }
}

/** Catalogues of one connection, without adult ones unless the connection allows them. */
export async function cataloguesOf(host: PluginHost, c: SourceConnection): Promise<SourceCatalogue[]> {
  const list = (await callSource<SourceCatalogue[]>(host, c, 'catalogues')) ?? []
  return list.filter((cat) => cat && cat.id && (c.get('allowNsfw') || !cat.nsfw))
}

export async function extensionsOf(host: PluginHost, c: SourceConnection): Promise<SourceExtension[] | null> {
  try {
    return (await callSource<SourceExtension[]>(host, c, 'extensions')) ?? []
  } catch (err) {
    // Plugins that don't host extensions don't implement the method.
    if (/does not implement/.test((err as Error).message)) return null
    throw err
  }
}

export async function manageExtension(host: PluginHost, c: SourceConnection, id: string, action: ExtensionAction) {
  if (!['install', 'update', 'uninstall'].includes(action)) throw new Error('Action must be install, update or uninstall')
  return callSource<SourceExtension | null>(host, c, 'manageExtension', id, action)
}
