import { createHash } from 'node:crypto'
import { decrypt, encrypt, MASK } from '../acquisition/secrets.js'
import { APP_NAME } from '../meta.js'
import { Setting } from '../model/index.js'

/**
 * Where podcast search looks. "apple" is the free public directory that most podcast apps use and
 * needs no account. "podcastindex" is the open directory; it needs a free API key and secret.
 * "off" sends no searches anywhere: shows are then added by feed address or OPML only.
 */
export const DIRECTORIES = ['apple', 'podcastindex', 'off'] as const
export type Directory = (typeof DIRECTORIES)[number]

export const DIRECTORY_SETTING = 'podcasts.directory'
const INDEX_KEY_SETTING = 'podcasts.podcastIndexKey'
const INDEX_SECRET_SETTING = 'podcasts.podcastIndexSecret'

export interface SearchResult {
  title: string
  author: string | null
  feedUrl: string
  imageUrl: string | null
  description: string | null
  categories: string[]
  episodeCount: number | null
  explicit: boolean
}

const DEFAULT_ENDPOINTS = { apple: 'https://itunes.apple.com/search', podcastindex: 'https://api.podcastindex.org/api/1.0/search/byterm' }
let endpoints = { ...DEFAULT_ENDPOINTS }

/** Points search at stand-in directories in tests; null restores the real ones. */
export function setSearchEndpoints(next: Partial<typeof DEFAULT_ENDPOINTS> | null) {
  endpoints = next ? { ...DEFAULT_ENDPOINTS, ...next } : { ...DEFAULT_ENDPOINTS }
}

const read = async (key: string) => ((await Setting.findByPk(key))?.get('value') as string | undefined) ?? null

export interface DirectorySettings {
  directory: Directory
  podcastIndexKey: string | null
  /** Masked once stored. */
  podcastIndexSecret: string | null
}

export async function directorySettings(): Promise<DirectorySettings> {
  const directory = (await read(DIRECTORY_SETTING)) as Directory | null
  const secret = await read(INDEX_SECRET_SETTING)
  return {
    directory: directory && (DIRECTORIES as readonly string[]).includes(directory) ? directory : 'apple',
    podcastIndexKey: await read(INDEX_KEY_SETTING),
    podcastIndexSecret: secret ? MASK : null
  }
}

export async function saveDirectorySettings(input: { directory?: unknown; podcastIndexKey?: unknown; podcastIndexSecret?: unknown }) {
  if (input.directory !== undefined) {
    if (!(DIRECTORIES as readonly unknown[]).includes(input.directory)) throw Object.assign(new Error(`directory must be one of ${DIRECTORIES.join(', ')}`), { name: 'BadInput' })
    await Setting.upsert({ key: DIRECTORY_SETTING, value: input.directory as string })
  }
  if (typeof input.podcastIndexKey === 'string') await Setting.upsert({ key: INDEX_KEY_SETTING, value: input.podcastIndexKey.trim() || null })
  if (typeof input.podcastIndexSecret === 'string' && input.podcastIndexSecret !== MASK) {
    const s = input.podcastIndexSecret.trim()
    await Setting.upsert({ key: INDEX_SECRET_SETTING, value: s ? await encrypt(s) : null })
  }
  const after = await directorySettings()
  if (after.directory === 'podcastindex' && (!after.podcastIndexKey || !after.podcastIndexSecret))
    throw Object.assign(new Error('The open podcast directory needs an API key and secret'), { name: 'BadInput' })
  return after
}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, { headers: { 'User-Agent': `${APP_NAME} podcast search`, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`The podcast directory answered ${res.status}`)
  return res.json()
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

async function searchApple(term: string, limit: number): Promise<SearchResult[]> {
  const url = new URL(endpoints.apple)
  url.search = new URLSearchParams({ media: 'podcast', entity: 'podcast', term, limit: String(limit) }).toString()
  const data = (await getJson(url.toString())) as { results?: Record<string, unknown>[] }
  return (data.results ?? [])
    .filter((r) => str(r.feedUrl))
    .map((r) => ({
      title: str(r.collectionName) ?? str(r.trackName) ?? 'Untitled podcast',
      author: str(r.artistName),
      feedUrl: str(r.feedUrl)!,
      imageUrl: str(r.artworkUrl600) ?? str(r.artworkUrl100),
      description: null,
      categories: Array.isArray(r.genres) ? (r.genres as unknown[]).filter((g): g is string => typeof g === 'string' && g !== 'Podcasts') : [],
      episodeCount: typeof r.trackCount === 'number' ? r.trackCount : null,
      explicit: r.collectionExplicitness === 'explicit'
    }))
}

async function searchIndex(term: string, limit: number): Promise<SearchResult[]> {
  const key = await read(INDEX_KEY_SETTING)
  const stored = await read(INDEX_SECRET_SETTING)
  if (!key || !stored) throw new Error('The open podcast directory needs an API key and secret (Admin, Podcasts)')
  const secret = await decrypt(stored)
  const now = String(Math.floor(Date.now() / 1000))
  const auth = createHash('sha1').update(key + secret + now).digest('hex')
  const url = new URL(endpoints.podcastindex)
  url.search = new URLSearchParams({ q: term, max: String(limit) }).toString()
  const data = (await getJson(url.toString(), { 'X-Auth-Key': key, 'X-Auth-Date': now, Authorization: auth })) as { feeds?: Record<string, unknown>[] }
  return (data.feeds ?? [])
    .filter((f) => str(f.url))
    .map((f) => ({
      title: str(f.title) ?? 'Untitled podcast',
      author: str(f.author) ?? str(f.ownerName),
      feedUrl: str(f.url)!,
      imageUrl: str(f.artwork) ?? str(f.image),
      description: str(f.description),
      categories: f.categories && typeof f.categories === 'object' ? Object.values(f.categories as Record<string, unknown>).filter((c): c is string => typeof c === 'string') : [],
      episodeCount: typeof f.episodeCount === 'number' ? f.episodeCount : null,
      explicit: f.explicit === true
    }))
}

/** Searches the chosen directory for shows. */
export async function searchPodcasts(term: string, limit = 25): Promise<{ directory: Directory; results: SearchResult[] }> {
  const { directory } = await directorySettings()
  const q = term.trim().slice(0, 200)
  if (!q || directory === 'off') return { directory, results: [] }
  const n = Math.min(50, Math.max(1, limit))
  return { directory, results: directory === 'podcastindex' ? await searchIndex(q, n) : await searchApple(q, n) }
}
