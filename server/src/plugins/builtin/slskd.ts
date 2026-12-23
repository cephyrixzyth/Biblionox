import { randomUUID } from 'node:crypto'
import type { AddRequest, ConnectionSettings, DownloadClient, DownloadStatus, Indexer, Plugin, PluginManifest, Release, SearchQuery } from '@biblionox/sdk'
import { baseUrl, expectOk, timeout } from './client-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.slskd',
  name: 'Soulseek (slskd)',
  version: '1.0.0',
  sdk: 1,
  description: 'Searches the Soulseek network and downloads through an slskd server. One connection serves as both indexer and download client.',
  provides: ['indexer', 'download-client'],
  protocols: ['soulseek'],
  permissions: ['network'],
  connectionSettings: {
    type: 'object',
    properties: {
      url: { type: 'string', title: 'slskd address (for example http://localhost:5030)' },
      apiKey: { type: 'string', title: 'API key', secret: true },
      downloadDir: { type: 'string', title: 'slskd download folder (as slskd sees it)', default: '/downloads' },
      searchSeconds: { type: 'number', title: 'Seconds to wait for search results', default: 12 }
    },
    required: ['url', 'apiKey']
  }
}

const EXTS = /\.(epub|kepub|azw3|mobi|pdf|m4b|m4a|mp3|flac|ogg|opus|cbz|cbr|cb7)$/i

async function call<T>(settings: ConnectionSettings, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${baseUrl(settings)}/api/v0${path}`, {
    method: init.method ?? 'GET',
    headers: { 'X-API-Key': String(settings.apiKey ?? ''), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: timeout()
  })
  await expectOk(res, 'slskd')
  const text = await res.text()
  return (text ? JSON.parse(text) : undefined) as T
}

interface ResponseFile {
  filename: string
  size: number
}
interface SearchResponse {
  username: string
  files: ResponseFile[]
  hasFreeUploadSlot?: boolean
  queueLength?: number
}

const dirOf = (f: string) => f.replace(/[\\/][^\\/]*$/, '')
const lastSegments = (dir: string, n: number) => dir.split(/[\\/]/).filter(Boolean).slice(-n)

/** Groups search answers by user and folder: one folder is one release. */
export function toReleases(responses: SearchResponse[]): Release[] {
  const out: Release[] = []
  for (const r of responses) {
    const folders = new Map<string, ResponseFile[]>()
    for (const f of r.files ?? []) {
      if (!EXTS.test(f.filename)) continue
      const dir = dirOf(f.filename)
      folders.set(dir, [...(folders.get(dir) ?? []), f])
    }
    for (const [dir, files] of folders) {
      out.push({
        guid: `slsk:${r.username}:${dir}`,
        title: lastSegments(dir, 2).join(' - '),
        protocol: 'soulseek',
        size: files.reduce((n, f) => n + (f.size ?? 0), 0),
        files: files.map((f) => ({ name: f.filename.split(/[\\/]/).pop()!, size: f.size })),
        extra: { username: r.username, directory: dir, files: files.map((f) => ({ filename: f.filename, size: f.size })), freeSlot: r.hasFreeUploadSlot ?? false, queue: r.queueLength ?? 0 }
      })
    }
  }
  return out
}

export const indexer: Indexer = {
  async search(settings, query: SearchQuery) {
    const id = randomUUID()
    const seconds = Math.min(20, Math.max(3, Number(settings.searchSeconds ?? 12)))
    await call(settings, '/searches', { method: 'POST', body: { id, searchText: query.term, searchTimeout: seconds * 1000 } })
    const until = Date.now() + (seconds + 4) * 1000
    while (Date.now() < until) {
      const s = await call<{ isComplete: boolean }>(settings, `/searches/${id}`)
      if (s.isComplete) break
      await new Promise((r) => setTimeout(r, 1000))
    }
    const responses = await call<SearchResponse[]>(settings, `/searches/${id}/responses`)
    try {
      await call(settings, `/searches/${id}`, { method: 'DELETE' })
    } catch {
      // Old searches are cleaned up by slskd anyway.
    }
    return toReleases(responses ?? [])
  },
  async recent() {
    // Soulseek has no feed of new files.
    return []
  },
  async test(settings) {
    const app = await call<{ version?: { current?: string } }>(settings, '/application')
    return { ok: true, message: `slskd ${app?.version?.current ?? ''}`.trim() }
  }
}

interface Transfer {
  id: string
  filename: string
  state: string
  percentComplete: number
}

interface Ref {
  username: string
  directory: string
}

export function folderStatus(ref: string, files: Transfer[], downloadDir: string): DownloadStatus {
  const { directory } = JSON.parse(ref) as Ref
  if (!files.length) return { ref, state: 'missing' }
  const failed = files.find((f) => /Completed, (Errored|Rejected|TimedOut|Cancelled|Aborted)/.test(f.state))
  if (failed) return { ref, state: 'failed', message: `${failed.filename.split(/[\\/]/).pop()}: ${failed.state}` }
  const done = files.every((f) => f.state === 'Completed, Succeeded')
  const progress = files.reduce((n, f) => n + f.percentComplete, 0) / files.length / 100
  return {
    ref,
    state: done ? 'completed' : files.every((f) => f.state.startsWith('Queued')) ? 'queued' : 'downloading',
    progress,
    // slskd saves a folder under its download folder, named after the remote folder.
    outputPath: done ? `${downloadDir.replace(/[\\/]+$/, '')}/${lastSegments(directory, 1)[0]}` : undefined
  }
}

export const client: DownloadClient = {
  async add(settings, req: AddRequest) {
    const extra = req.release.extra as { username?: string; directory?: string; files?: { filename: string; size: number }[] } | undefined
    if (!extra?.username || !extra.files?.length) throw new Error('This release did not come from Soulseek')
    await call(settings, `/transfers/downloads/${encodeURIComponent(extra.username)}`, { method: 'POST', body: extra.files })
    return { ref: JSON.stringify({ username: extra.username, directory: extra.directory }) }
  },
  async status(settings, refs) {
    const out: DownloadStatus[] = []
    for (const ref of refs) {
      const { username, directory } = JSON.parse(ref) as Ref
      let files: Transfer[] = []
      try {
        const user = await call<{ directories: { directory: string; files: Transfer[] }[] }>(settings, `/transfers/downloads/${encodeURIComponent(username)}`)
        files = user.directories.filter((d) => d.directory === directory).flatMap((d) => d.files)
      } catch (err) {
        if (!/answered 404/.test(String(err))) throw err
      }
      out.push(folderStatus(ref, files, String(settings.downloadDir ?? '/downloads')))
    }
    return out
  },
  async remove(settings, ref) {
    const { username, directory } = JSON.parse(ref) as Ref
    let user: { directories: { directory: string; files: Transfer[] }[] }
    try {
      user = await call(settings, `/transfers/downloads/${encodeURIComponent(username)}`)
    } catch (err) {
      // Nothing left from this person: it is already gone.
      if (/answered 404/.test(String(err))) return
      throw err
    }
    for (const f of user.directories.filter((d) => d.directory === directory).flatMap((d) => d.files)) {
      await call(settings, `/transfers/downloads/${encodeURIComponent(username)}/${f.id}?remove=true`, { method: 'DELETE' })
    }
  },
  async test(settings) {
    const r = await indexer.test(settings)
    return { ok: r.ok, message: r.message }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('indexer', indexer)
    api.register('download-client', client)
  }
}
export default plugin
