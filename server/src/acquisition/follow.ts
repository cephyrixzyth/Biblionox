import type { MetadataCandidate, MetadataQuery } from '@biblionox/sdk'
import type { Sequelize } from 'sequelize'
import { Contributor, Follow, Series, type AcquireFormat } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { normalise } from './release.js'
import { findOrCreateWork, hasLocalCopy, loadWork, want } from './wanted.js'

export interface FollowInput {
  kind: 'author' | 'series'
  name: string
  libraryId?: string | null
  formats?: AcquireFormat[]
  /** Profile id per format. */
  profileIds?: Partial<Record<AcquireFormat, string>>
  /** Only books released on or after this date (YYYY-MM-DD). Leave out to want the back catalogue too. */
  since?: string | null
  createdBy?: string
}

export async function createFollow(input: FollowInput) {
  const name = input.name?.trim()
  if (!name) throw new Error('A name is needed')
  if (!['author', 'series'].includes(input.kind)) throw new Error('Follow an author or a series')
  const formats = input.formats?.length ? input.formats : ['ebook']
  if (!formats.every((f) => ['ebook', 'audiobook', 'comic'].includes(f))) throw new Error('Formats must be ebook, audiobook or comic')
  if (input.since && !/^\d{4}-\d{2}-\d{2}$/.test(input.since)) throw new Error('The start date must look like 2026-01-31')
  const existing = await Follow.findOne({ where: { kind: input.kind, name } })
  if (existing) return existing
  const contributor = input.kind === 'author' ? await Contributor.findOne({ where: { name } }) : null
  const series = input.kind === 'series' ? await Series.findOne({ where: { name } }) : null
  return Follow.create({
    kind: input.kind,
    name,
    contributorId: contributor?.get('id') ?? null,
    seriesId: series?.get('id') ?? null,
    libraryId: input.libraryId ?? null,
    formats,
    profileIds: input.profileIds ?? {},
    since: input.since ?? null,
    createdBy: input.createdBy ?? null
  })
}

/** "2026", "2026-03" and "2026-03-14" all become a full date. */
export function fullDate(d?: string): string | null {
  if (!d) return null
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(d)
  if (!m) return null
  return `${m[1]}-${m[2] ?? '01'}-${m[3] ?? '01'}`
}

function belongs(c: MetadataCandidate, kind: 'author' | 'series', name: string) {
  const n = normalise(name)
  if (kind === 'author') return (c.authors ?? []).some((a) => normalise(a) === n)
  return (c.series ?? []).some((s) => normalise(s.name) === n)
}

/**
 * Asks the metadata providers for everything by the author (or in the series), adds the books
 * the library doesn't have yet, and wants each followed format. Returns the wanted items that
 * are ready to search for now.
 */
export async function refreshFollow(sequelize: Sequelize, host: PluginHost, followId: string, providerOrder: string[]) {
  const follow = await Follow.findByPk(followId)
  if (!follow) throw new Error('Follow not found')
  const kind = follow.get('kind') as 'author' | 'series'
  const name = follow.get('name') as string
  const enabled = await host.providers('metadata-provider')
  const order = [...providerOrder.filter((p) => enabled.includes(p)), ...enabled.filter((p) => !providerOrder.includes(p))]
  const query: MetadataQuery = kind === 'author' ? { author: name } : { title: name }
  const found = new Map<string, MetadataCandidate>()
  for (const id of order) {
    let list: MetadataCandidate[]
    try {
      list = await host.invoke<MetadataCandidate[]>(id, 'metadata-provider', 'search', [query])
    } catch {
      continue
    }
    for (const c of list ?? []) {
      if (!c.title || !belongs(c, kind, name)) continue
      const key = normalise(c.title)
      const prev = found.get(key)
      // The first provider in the order wins; later ones fill in gaps such as a release date.
      found.set(key, prev ? { ...c, ...prev, publishedDate: prev.publishedDate ?? c.publishedDate } : c)
    }
  }

  const since = follow.get('since') as string | null
  const formats = follow.get('formats') as AcquireFormat[]
  const profiles = (follow.get('profileIds') as Partial<Record<AcquireFormat, string>>) ?? {}
  const ready: string[] = []
  let added = 0
  for (const c of found.values()) {
    const date = fullDate(c.publishedDate)
    if (since && (!date || date < since)) continue
    const series = kind === 'series' ? (c.series?.find((s) => normalise(s.name) === normalise(name)) ?? { name }) : c.series?.[0]
    const { work, created } = await findOrCreateWork(sequelize, {
      title: c.title,
      authors: c.authors,
      isbn: c.isbn,
      series,
      publishedDate: date ?? undefined,
      description: c.description,
      language: c.language,
      externalIds: c.externalIds
    })
    if (created) added++
    const loaded = await loadWork(work.get('id') as string)
    for (const format of formats) {
      if (loaded && hasLocalCopy(loaded, format)) continue
      const row = await want({ workId: work.get('id') as string, format, libraryId: follow.get('libraryId') as string | null, profileId: profiles[format] ?? null, releaseDate: date, followId })
      if (row.get('status') === 'wanted') ready.push(row.get('id') as string)
    }
  }
  follow.set('lastCheckedAt', new Date())
  await follow.save()
  return { found: found.size, added, ready }
}

export async function followJson(f: Follow) {
  return {
    id: f.get('id'),
    kind: f.get('kind'),
    name: f.get('name'),
    libraryId: f.get('libraryId') ?? null,
    formats: f.get('formats'),
    profileIds: f.get('profileIds'),
    since: f.get('since') ?? null,
    lastCheckedAt: f.get('lastCheckedAt') ?? null,
    createdAt: f.get('createdAt')
  }
}
