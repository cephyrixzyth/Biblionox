import type { ConnectionSettings, ExtensionPoint, MediaKind, PluginManifest, Protocol, Release, SearchQuery } from '@biblionox/sdk'
import { Op } from 'sequelize'
import { ClientConnection, IndexerConnection, PluginRecord } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { maskSettings, openSettings, sealSettings } from './secrets.js'

export type ConnectionKind = 'indexer' | 'client'
const point = (kind: ConnectionKind): ExtensionPoint => (kind === 'indexer' ? 'indexer' : 'download-client')
const modelFor = (kind: ConnectionKind) => (kind === 'indexer' ? IndexerConnection : ClientConnection)
type Connection = IndexerConnection | ClientConnection

export async function manifestOf(pluginId: string): Promise<PluginManifest | null> {
  const rec = await PluginRecord.findByPk(pluginId)
  return rec ? (rec.get('manifest') as PluginManifest) : null
}

/** Plugins that can back a new connection of this kind. */
export async function connectionTypes(kind: ConnectionKind) {
  const recs = await PluginRecord.findAll({ order: [['id', 'ASC']] })
  return recs
    .map((r) => ({ rec: r, manifest: r.get('manifest') as PluginManifest }))
    .filter(({ manifest }) => manifest.provides.includes(point(kind)))
    .map(({ rec, manifest }) => ({
      pluginId: rec.get('id') as string,
      name: manifest.name,
      description: manifest.description,
      protocols: manifest.protocols ?? [],
      settings: manifest.connectionSettings ?? { type: 'object', properties: {} },
      enabled: rec.get('enabled') as boolean
    }))
}

export async function connectionJson(c: Connection, kind: ConnectionKind) {
  const manifest = await manifestOf(c.get('pluginId') as string)
  const base = {
    id: c.get('id'),
    name: c.get('name'),
    pluginId: c.get('pluginId'),
    pluginName: manifest?.name ?? c.get('pluginId'),
    protocols: manifest?.protocols ?? [],
    settings: maskSettings(manifest?.connectionSettings, c.get('settings') as Record<string, unknown>),
    enabled: c.get('enabled'),
    priority: c.get('priority'),
    lastError: c.get('lastError') ?? null
  }
  if (kind === 'indexer') return { ...base, kinds: c.get('kinds'), rss: c.get('rss'), failingSince: c.get('failingSince') ?? null }
  return { ...base, category: c.get('category') ?? null, remotePath: c.get('remotePath') ?? null, localPath: c.get('localPath') ?? null, removeAfterImport: c.get('removeAfterImport') }
}

export interface ConnectionInput {
  name?: string
  pluginId?: string
  settings?: Record<string, unknown>
  enabled?: boolean
  priority?: number
  kinds?: MediaKind[]
  rss?: boolean
  category?: string | null
  remotePath?: string | null
  localPath?: string | null
  removeAfterImport?: boolean
}

export async function saveConnection(kind: ConnectionKind, input: ConnectionInput, id?: string) {
  const Model = modelFor(kind)
  const existing = id ? await Model.findByPk(id) : null
  if (id && !existing) throw new Error('Connection not found')
  const pluginId = existing ? (existing.get('pluginId') as string) : input.pluginId
  if (!pluginId) throw new Error('Choose what kind of connection this is')
  const manifest = await manifestOf(pluginId)
  if (!manifest?.provides.includes(point(kind))) throw new Error(`${pluginId} is not ${kind === 'indexer' ? 'an indexer' : 'a download client'} plugin`)
  const name = input.name?.trim() ?? (existing?.get('name') as string | undefined) ?? manifest.name
  if (!name) throw new Error('A name is needed')
  const stored = (existing?.get('settings') as Record<string, unknown>) ?? {}
  const settings = existing && !input.settings ? stored : await sealSettings(manifest.connectionSettings, input.settings ?? {}, stored)
  const fields: Record<string, unknown> = { name, pluginId, settings }
  for (const k of ['enabled', 'priority', 'kinds', 'rss', 'category', 'remotePath', 'localPath', 'removeAfterImport'] as const) if (input[k] !== undefined) fields[k] = input[k]
  if (kind === 'indexer' && fields.kinds !== undefined && !(Array.isArray(fields.kinds) && fields.kinds.every((k) => ['ebook', 'audiobook', 'comic'].includes(k)))) throw new Error('Kinds must be ebook, audiobook or comic')
  if (existing) {
    existing.set(fields)
    await existing.save()
    return existing
  }
  return Model.create(fields)
}

/** The settings a plugin gets: decrypted, with defaults filled in. */
export async function liveSettings(c: Connection): Promise<ConnectionSettings> {
  const manifest = await manifestOf(c.get('pluginId') as string)
  return openSettings(manifest?.connectionSettings, c.get('settings') as Record<string, unknown>)
}

export async function testConnection(host: PluginHost, kind: ConnectionKind, c: Connection) {
  try {
    const result = await host.invoke<{ ok: boolean; message?: string }>(c.get('pluginId') as string, point(kind), 'test', [await liveSettings(c)])
    c.set('lastError', result.ok ? null : (result.message ?? 'Test failed'))
    await c.save()
    return result
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    c.set('lastError', message)
    await c.save()
    return { ok: false, message }
  }
}

export interface FoundRelease extends Release {
  indexerId: string
  indexerName: string
  indexerPriority: number
}

/** Indexers that failed in the last few minutes are left out of automatic searches. */
const BACKOFF_MS = 5 * 60_000
const lastFailure = new Map<string, number>()

/** Asks every enabled indexer that serves this kind. One failing indexer doesn't stop the others. */
export async function searchIndexers(host: PluginHost, query: SearchQuery, options: { interactive?: boolean; indexerIds?: string[] } = {}) {
  const where: Record<string, unknown> = { enabled: true }
  if (options.indexerIds?.length) where.id = { [Op.in]: options.indexerIds }
  const indexers = (await IndexerConnection.findAll({ where, order: [['priority', 'ASC']] })).filter((i) => (i.get('kinds') as string[]).includes(query.kind))
  const releases: FoundRelease[] = []
  const errors: { indexer: string; error: string }[] = []
  await Promise.all(
    indexers.map(async (ix) => {
      const failing = ix.get('failingSince') as Date | null
      if (!options.interactive && failing && Date.now() - (lastFailure.get(ix.get('id') as string) ?? 0) < BACKOFF_MS) return
      try {
        const found = await host.invoke<Release[]>(ix.get('pluginId') as string, 'indexer', 'search', [await liveSettings(ix), query])
        for (const r of found ?? []) releases.push({ ...r, indexerId: ix.get('id') as string, indexerName: ix.get('name') as string, indexerPriority: ix.get('priority') as number })
        lastFailure.delete(ix.get('id') as string)
        if (failing || ix.get('lastError')) {
          ix.set({ failingSince: null, lastError: null })
          await ix.save()
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        errors.push({ indexer: ix.get('name') as string, error: message })
        lastFailure.set(ix.get('id') as string, Date.now())
        ix.set({ lastError: message, failingSince: failing ?? new Date() })
        await ix.save()
      }
    })
  )
  return { releases, errors }
}

/** Newest releases from one indexer, for the feed check. */
export async function recentReleases(host: PluginHost, ix: IndexerConnection, kind: MediaKind): Promise<FoundRelease[]> {
  const found = await host.invoke<Release[]>(ix.get('pluginId') as string, 'indexer', 'recent', [await liveSettings(ix), kind])
  return (found ?? []).map((r) => ({ ...r, indexerId: ix.get('id') as string, indexerName: ix.get('name') as string, indexerPriority: ix.get('priority') as number }))
}

/** The first enabled download client (by priority) whose plugin handles the protocol. */
export async function clientFor(protocol: Protocol): Promise<ClientConnection | null> {
  for (const c of await ClientConnection.findAll({ where: { enabled: true }, order: [['priority', 'ASC'], ['createdAt', 'ASC']] })) {
    const manifest = await manifestOf(c.get('pluginId') as string)
    if (manifest?.protocols?.includes(protocol)) return c
  }
  return null
}

/** Translates a path as the download client sees it into one this server can open. */
export function mapPath(clientPath: string, remote?: string | null, local?: string | null): string {
  if (!remote || !local) return clientPath
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const from = norm(remote)
  const p = norm(clientPath)
  if (p !== from && !p.startsWith(`${from}/`)) return clientPath
  return norm(local) + p.slice(from.length)
}
