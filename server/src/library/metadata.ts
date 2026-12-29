import { syncClasses } from './classification.js'
import { syncGenres } from './genres.js'
import { addWorkTags } from './tags.js'
import { MetadataValue, type MetadataEntity } from '../model/index.js'

export const USER_SOURCE = 'user'
export const providerSource = (providerId: string) => `provider:${providerId}`

/** Stores what a provider said about a field. A refresh replaces the provider's snapshot, never the user's edit. */
export async function recordProvider(entityType: MetadataEntity, entityId: string, providerId: string, field: string, value: unknown) {
  return upsert(entityType, entityId, providerSource(providerId), field, value)
}

/** Stores the user's own value for a field; it wins over every provider until cleared. */
export async function setOverride(entityType: MetadataEntity, entityId: string, field: string, value: unknown) {
  return upsert(entityType, entityId, USER_SOURCE, field, value)
}

/** Stores a value under any source, such as what a book's own file says. */
export async function recordSource(entityType: MetadataEntity, entityId: string, source: string, field: string, value: unknown) {
  return upsert(entityType, entityId, source, field, value)
}

export async function clearOverride(entityType: MetadataEntity, entityId: string, field: string) {
  await MetadataValue.destroy({ where: { entityType, entityId, field, source: USER_SOURCE } })
  if (entityType === 'work') await follow(entityId, field)
}

/** Brings the rows the library filters go by up to date with a changed value. */
async function follow(workId: string, field: string) {
  if (field === 'genres') await syncGenres(workId)
  if (field === 'ddc' || field === 'lcc') await syncClasses(workId)
}

export interface EffectiveValue {
  value: unknown
  source: string | null
}

/**
 * The value shown to users: the user's override, else the first provider in priority order
 * that has one, else the fallback (usually what the file itself says).
 */
export async function effective(
  entityType: MetadataEntity,
  entityId: string,
  field: string,
  providerPriority: string[],
  fallback: unknown = null
): Promise<EffectiveValue> {
  const rows = await MetadataValue.findAll({ where: { entityType, entityId, field } })
  const bySource = new Map(rows.map((r) => [r.get('source') as string, r.get('value')]))
  if (bySource.has(USER_SOURCE)) return { value: bySource.get(USER_SOURCE), source: USER_SOURCE }
  for (const p of providerPriority) {
    const src = providerSource(p)
    if (bySource.has(src)) return { value: bySource.get(src), source: src }
  }
  return { value: fallback, source: null }
}

// Fields whose values become the work's tags, which per-person tag limits match.
const TAG_FIELDS = new Set(['subjects', 'genres', 'tags'])

async function upsert(entityType: MetadataEntity, entityId: string, source: string, field: string, value: unknown) {
  if (entityType === 'work' && TAG_FIELDS.has(field) && Array.isArray(value)) await addWorkTags(entityId, value.map(String))
  const existing = await MetadataValue.findOne({ where: { entityType, entityId, field, source } })
  let row: MetadataValue
  if (existing) {
    existing.set('value', value)
    row = await existing.save()
  } else row = await MetadataValue.create({ entityType, entityId, field, source, value })
  if (entityType === 'work') await follow(entityId, field)
  return row
}
