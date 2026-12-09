import type {
  BrowsePage,
  BrowseQuery,
  ConnectionSettings,
  ExtensionAction,
  PageImage,
  Plugin,
  PluginManifest,
  SeriesStatus,
  Source,
  SourceCatalogue,
  SourceChapter,
  SourceExtension,
  SourceSeries
} from '@biblionox/sdk'
import { baseUrl, expectOk, timeout } from './client-util.js'

/**
 * Drives the optional extension host: a separate service (its own container, run on a JVM) that
 * loads manga source extensions in the common Android format and answers "list catalogues",
 * "search", "list chapters" and "list pages" over GraphQL. This plugin only turns those answers
 * into the source interface; downloading, packing and filing happen in the server.
 */
export const manifest: PluginManifest = {
  id: 'builtin.extension-host',
  name: 'Extension host',
  version: '1.0.0',
  sdk: 1,
  description:
    'Browses and downloads from the catalogues of manga source extensions installed in the extension host service. Biblionox ships no extensions and suggests no repositories.',
  provides: ['source'],
  permissions: ['network'],
  connectionSettings: {
    type: 'object',
    properties: {
      url: { type: 'string', title: 'Extension host address (for example http://extension-host:4567)' },
      username: { type: 'string', title: 'User name (when the host asks for one)' },
      password: { type: 'string', title: 'Password', secret: true }
    },
    required: ['url']
  }
}

function headers(settings: ConnectionSettings): Record<string, string> {
  const user = String(settings.username ?? '')
  if (!user) return {}
  return { Authorization: `Basic ${Buffer.from(`${user}:${String(settings.password ?? '')}`).toString('base64')}` }
}

/** Absolute address of something the host gave as a path. */
function absolute(settings: ConnectionSettings, url: string | null | undefined): string | undefined {
  if (!url) return undefined
  return /^https?:\/\//i.test(url) ? url : `${baseUrl(settings)}${url.startsWith('/') ? '' : '/'}${url}`
}

export async function gql<T>(settings: ConnectionSettings, query: string, variables: Record<string, unknown> = {}, ms = 60_000): Promise<T> {
  const res = await fetch(`${baseUrl(settings)}/api/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers(settings) },
    body: JSON.stringify({ query, variables }),
    signal: timeout(ms)
  })
  await expectOk(res, 'The extension host')
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] }
  if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; ').slice(0, 500))
  if (!body.data) throw new Error('The extension host sent an empty answer')
  return body.data
}

interface HostSource {
  id: string
  name: string
  lang: string
  displayName?: string
  iconUrl?: string
  isNsfw?: boolean
  supportsLatest?: boolean
}

interface HostManga {
  id: number
  title: string
  thumbnailUrl?: string | null
  author?: string | null
  artist?: string | null
  description?: string | null
  genre?: string[] | null
  status?: string | null
  realUrl?: string | null
}

interface HostChapter {
  id: number
  name: string
  chapterNumber?: number | null
  scanlator?: string | null
  uploadDate?: string | number | null
  realUrl?: string | null
  pageCount?: number | null
}

interface HostExtension {
  pkgName: string
  name: string
  lang?: string
  versionName?: string
  isInstalled: boolean
  hasUpdate?: boolean
  isObsolete?: boolean
  isNsfw?: boolean
  iconUrl?: string
}

const MANGA_FIELDS = 'id title thumbnailUrl author artist description genre status realUrl'
const CHAPTER_FIELDS = 'id name chapterNumber scanlator uploadDate realUrl pageCount'
const EXTENSION_FIELDS = 'pkgName name lang versionName isInstalled hasUpdate isObsolete isNsfw iconUrl'

const STATUS: Record<string, SeriesStatus> = {
  ONGOING: 'ongoing',
  COMPLETED: 'completed',
  PUBLISHING_FINISHED: 'completed',
  CANCELLED: 'cancelled',
  ON_HIATUS: 'hiatus'
}

/** Authors and artists arrive as one comma-separated string. */
const people = (s?: string | null) =>
  (s ?? '')
    .split(/\s*[,;]\s*/)
    .map((p) => p.trim())
    .filter(Boolean)

export function toSeries(settings: ConnectionSettings, m: HostManga): SourceSeries {
  return {
    key: String(m.id),
    title: m.title,
    coverUrl: absolute(settings, m.thumbnailUrl),
    authors: people(m.author),
    artists: people(m.artist),
    description: m.description?.trim() || undefined,
    genres: m.genre?.filter(Boolean) ?? [],
    status: (m.status && STATUS[m.status]) || 'unknown',
    url: m.realUrl ?? undefined
  }
}

export function toChapter(c: HostChapter): SourceChapter {
  const uploaded = Number(c.uploadDate ?? 0)
  const n = c.chapterNumber
  return {
    key: String(c.id),
    name: c.name,
    number: n !== null && n !== undefined && n >= 0 ? n : undefined,
    scanlator: c.scanlator?.trim() || undefined,
    uploadedAt: uploaded > 0 ? new Date(uploaded).toISOString() : undefined,
    url: c.realUrl ?? undefined,
    pageCount: c.pageCount && c.pageCount > 0 ? c.pageCount : undefined
  }
}

const toExtension = (e: HostExtension): SourceExtension => ({
  id: e.pkgName,
  name: e.name,
  lang: e.lang,
  version: e.versionName,
  installed: e.isInstalled,
  hasUpdate: e.hasUpdate ?? false,
  obsolete: e.isObsolete ?? false,
  nsfw: e.isNsfw ?? false,
  iconUrl: e.iconUrl
})

const MODES = { popular: 'POPULAR', latest: 'LATEST', search: 'SEARCH' } as const

const id = (key: string) => {
  const n = Number(key)
  if (!Number.isInteger(n) || n < 0) throw new Error('Unknown series or chapter id')
  return n
}

export const extensionHost: Source = {
  async catalogues(settings) {
    const data = await gql<{ sources: { nodes: HostSource[] } }>(settings, `query { sources { nodes { id name lang displayName iconUrl isNsfw supportsLatest } } }`)
    return data.sources.nodes.map(
      (s): SourceCatalogue => ({
        id: String(s.id),
        name: s.displayName || s.name,
        lang: s.lang || undefined,
        nsfw: !!s.isNsfw,
        supportsLatest: !!s.supportsLatest,
        iconUrl: absolute(settings, s.iconUrl)
      })
    )
  },

  async browse(settings, q: BrowseQuery): Promise<BrowsePage> {
    const mode = MODES[q.mode]
    if (!mode) throw new Error('Browse mode must be popular, latest or search')
    const data = await gql<{ fetchSourceManga: { hasNextPage: boolean; mangas: HostManga[] } }>(
      settings,
      `mutation Browse($input: FetchSourceMangaInput!) { fetchSourceManga(input: $input) { hasNextPage mangas { ${MANGA_FIELDS} } } }`,
      { input: { source: q.catalogue, type: mode, page: Math.max(1, q.page || 1), ...(q.mode === 'search' ? { query: q.query ?? '' } : {}) } },
      120_000
    )
    return { items: data.fetchSourceManga.mangas.map((m) => toSeries(settings, m)), hasMore: data.fetchSourceManga.hasNextPage }
  },

  async series(settings, _catalogue, key) {
    const data = await gql<{ fetchManga: { manga: HostManga } }>(settings, `mutation Series($id: Int!) { fetchManga(input: { id: $id }) { manga { ${MANGA_FIELDS} } } }`, { id: id(key) }, 120_000)
    return toSeries(settings, data.fetchManga.manga)
  },

  async chapters(settings, _catalogue, seriesKey) {
    const data = await gql<{ fetchChapters: { chapters: HostChapter[] } }>(
      settings,
      `mutation Chapters($id: Int!) { fetchChapters(input: { mangaId: $id }) { chapters { ${CHAPTER_FIELDS} } } }`,
      { id: id(seriesKey) },
      120_000
    )
    return data.fetchChapters.chapters.map(toChapter)
  },

  async pages(settings, _catalogue, chapterKey): Promise<PageImage[]> {
    const data = await gql<{ fetchChapterPages: { pages: string[] } }>(settings, `mutation Pages($id: Int!) { fetchChapterPages(input: { chapterId: $id }) { pages } }`, { id: id(chapterKey) }, 120_000)
    const auth = headers(settings)
    return data.fetchChapterPages.pages.map((p) => ({ url: absolute(settings, p)!, headers: auth }))
  },

  async image(settings, url) {
    const target = absolute(settings, url)!
    // Only the host's own images get its sign-in.
    const own = new URL(target).origin === new URL(baseUrl(settings)).origin
    const res = await fetch(target, { headers: own ? headers(settings) : {}, signal: timeout(30_000) })
    await expectOk(res, 'The image server')
    return { dataBase64: Buffer.from(await res.arrayBuffer()).toString('base64'), mime: (res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0] }
  },

  async test(settings) {
    try {
      const data = await gql<{ sources: { nodes: HostSource[] } }>(settings, `query { sources { nodes { id } } }`, {}, 20_000)
      const n = data.sources.nodes.length
      return { ok: true, message: `Connected. ${n} catalogue${n === 1 ? '' : 's'} available.` }
    } catch (err) {
      return { ok: false, message: (err as Error).message }
    }
  },

  async extensions(settings) {
    const data = await gql<{ fetchExtensions: { extensions: HostExtension[] } }>(
      settings,
      `mutation Extensions { fetchExtensions(input: {}) { extensions { ${EXTENSION_FIELDS} } } }`,
      {},
      120_000
    )
    return data.fetchExtensions.extensions.map(toExtension).sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name))
  },

  async manageExtension(settings, extensionId, action: ExtensionAction) {
    const patch = action === 'install' ? { install: true } : action === 'update' ? { update: true } : { uninstall: true }
    const data = await gql<{ updateExtension: { extension: HostExtension | null } }>(
      settings,
      `mutation Manage($input: UpdateExtensionInput!) { updateExtension(input: $input) { extension { ${EXTENSION_FIELDS} } } }`,
      { input: { id: extensionId, patch } },
      300_000
    )
    return data.updateExtension.extension ? toExtension(data.updateExtension.extension) : null
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('source', extensionHost)
  }
}
export default plugin
