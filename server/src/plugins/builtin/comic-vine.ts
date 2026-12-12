import type { MetadataCandidate, MetadataQuery, Plugin, PluginManifest } from '@biblionox/sdk'
import { getJson, norm, plainText, similarity } from './meta-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.comic-vine',
  name: 'Comic Vine',
  version: '1.0.0',
  sdk: 1,
  description: 'Western comic details from Comic Vine: series (volumes), issue numbers, cover dates, creators and story arcs. Needs a free API key from comicvine.gamespot.com/api.',
  provides: ['metadata-provider'],
  permissions: ['network'],
  metadataKinds: ['comic'],
  settings: { type: 'object', properties: { apiKey: { type: 'string', title: 'API key', secret: true } } }
}

export interface CvVolume {
  id: number
  name?: string
  start_year?: string
  publisher?: { name?: string }
  count_of_issues?: number
  description?: string
  image?: { original_url?: string }
  site_detail_url?: string
}

export interface CvIssue {
  id: number
  name?: string | null
  issue_number?: string
  cover_date?: string
  store_date?: string
  description?: string
  image?: { original_url?: string }
  volume?: { id: number; name?: string }
  site_detail_url?: string
  person_credits?: { name: string; role?: string }[]
  story_arc_credits?: { name: string }[]
}

const ROLE: Record<string, string> = { writer: 'writer', penciler: 'artist', penciller: 'artist', artist: 'artist', inker: 'artist', colorist: 'colorist', letterer: 'letterer', editor: 'editor', cover: 'artist' }

/** Comic Vine lists several roles in one string ("penciler, inker"). */
export function creditsOf(people: CvIssue['person_credits']): { name: string; role: string }[] {
  const out: { name: string; role: string }[] = []
  for (const p of people ?? []) for (const r of (p.role ?? '').split(/,\s*/)) if (ROLE[r.toLowerCase()]) out.push({ name: p.name, role: ROLE[r.toLowerCase()] })
  return out.filter((c, i) => out.findIndex((d) => d.name === c.name && d.role === c.role) === i)
}

const sameIssue = (a?: string, b?: string) => !!a && !!b && norm(a).replace(/^0+(?=\d)/, '') === norm(b).replace(/^0+(?=\d)/, '')

export function volumeScore(v: CvVolume, query: MetadataQuery): number {
  let c = 0.4 + 0.45 * similarity(query.series ?? query.title, v.name)
  if (query.year && v.start_year === query.year) c += 0.15
  return Math.min(1, c)
}

export function issueCandidate(issue: CvIssue, volume: CvVolume | undefined, query: MetadataQuery, volumeConfidence: number): MetadataCandidate {
  const credits = creditsOf(issue.person_credits)
  const series = issue.volume?.name ?? volume?.name ?? ''
  let confidence = volumeConfidence
  if (query.issue) confidence = sameIssue(query.issue, issue.issue_number) ? Math.min(1, confidence + 0.1) : confidence * 0.5
  return {
    title: issue.name || `${series} #${issue.issue_number ?? ''}`.trim(),
    authors: credits.filter((c) => c.role === 'writer').map((c) => c.name),
    credits,
    description: plainText(issue.description),
    publishedDate: issue.cover_date ?? issue.store_date,
    publisher: volume?.publisher?.name,
    series: series ? [{ name: series, position: issue.issue_number }] : [],
    issueNumber: issue.issue_number,
    volume: volume?.start_year,
    coverUrl: issue.image?.original_url,
    externalIds: { comicvine: `4000-${issue.id}`, ...(issue.volume?.id ? { comicvineVolume: `4050-${issue.volume.id}` } : {}) },
    subjects: (issue.story_arc_credits ?? []).map((a) => a.name),
    confidence: Math.round(confidence * 1000) / 1000
  }
}

export function volumeCandidate(v: CvVolume, query: MetadataQuery): MetadataCandidate {
  return {
    title: v.name ?? '',
    description: plainText(v.description),
    publishedDate: v.start_year,
    publisher: v.publisher?.name,
    series: v.name ? [{ name: v.name }] : [],
    volume: v.start_year,
    coverUrl: v.image?.original_url,
    externalIds: { comicvineVolume: `4050-${v.id}` },
    confidence: volumeScore(v, query)
  }
}

/** Finds the series, then the issue in it. Exported with an endpoint override for tests. */
export async function searchComicVine(query: MetadataQuery, settings: Record<string, unknown>, base = 'https://comicvine.gamespot.com/api'): Promise<MetadataCandidate[]> {
  if (query.kind && query.kind !== 'comic') return []
  const key = settings.apiKey as string | undefined
  // Without a key there is nothing to ask; stay quiet rather than fail every match.
  if (!key) return []
  const series = query.series ?? query.title
  if (!series) return []
  const common = `api_key=${encodeURIComponent(key)}&format=json`
  const vols = await getJson<{ results?: CvVolume[]; error?: string }>(
    `${base}/search/?${common}&resources=volume&limit=10&query=${encodeURIComponent(series)}&field_list=id,name,start_year,publisher,count_of_issues,description,image,site_detail_url`,
    {},
    'Comic Vine'
  )
  const volumes = (vols.results ?? []).map((v) => ({ v, c: volumeScore(v, query) })).sort((a, b) => b.c - a.c)
  if (!query.issue) return volumes.map(({ v }) => volumeCandidate(v, query))
  const out: MetadataCandidate[] = []
  for (const { v, c } of volumes.slice(0, 3)) {
    const issues = await getJson<{ results?: CvIssue[] }>(
      `${base}/issues/?${common}&filter=volume:${v.id},issue_number:${encodeURIComponent(query.issue)}&field_list=id,name,issue_number,cover_date,store_date,description,image,volume,site_detail_url`,
      {},
      'Comic Vine'
    )
    for (const i of issues.results ?? []) out.push(issueCandidate(i, v, query, c))
  }
  out.sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
  // Creators and arcs are only on the issue's own page; fetch them for the best match.
  const best = out[0]
  if (best && (best.confidence ?? 0) >= 0.7) {
    const id = best.externalIds!.comicvine
    try {
      const full = await getJson<{ results?: CvIssue }>(`${base}/issue/${id}/?${common}&field_list=id,name,issue_number,cover_date,store_date,description,image,volume,person_credits,story_arc_credits`, {}, 'Comic Vine')
      if (full.results) out[0] = { ...issueCandidate(full.results, volumes.find((x) => x.v.id === full.results!.volume?.id)?.v, query, best.confidence ?? 0), confidence: best.confidence }
    } catch {
      // Keep the list result.
    }
  }
  return out
}

let settings: () => Record<string, unknown> = () => ({})

const plugin: Plugin = {
  register(api) {
    settings = () => api.settings()
    api.register('metadata-provider', { search: (query: MetadataQuery) => searchComicVine(query, settings()) })
  }
}
export default plugin
