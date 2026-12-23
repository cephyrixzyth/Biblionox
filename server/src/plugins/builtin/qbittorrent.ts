import { randomUUID } from 'node:crypto'
import type { AddRequest, ConnectionSettings, DownloadClient, DownloadStatus, Plugin, PluginManifest } from '@biblionox/sdk'
import { baseUrl, clientSettings, expectOk, magnetHash, timeout } from './client-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.qbittorrent',
  name: 'qBittorrent',
  version: '1.0.0',
  sdk: 1,
  description: 'Sends torrents to qBittorrent through its Web UI and follows them until they finish.',
  provides: ['download-client'],
  protocols: ['torrent'],
  permissions: ['network'],
  connectionSettings: clientSettings()
}

const sessions = new Map<string, string>()

async function request(settings: ConnectionSettings, path: string, body?: URLSearchParams | FormData, retry = true): Promise<Response> {
  const url = baseUrl(settings)
  const cookie = sessions.get(url)
  const res = await fetch(`${url}/api/v2${path}`, {
    method: body ? 'POST' : 'GET',
    body,
    headers: { ...(cookie ? { Cookie: cookie } : {}), Referer: url },
    signal: timeout()
  })
  if (res.status === 403 && retry) {
    await login(settings)
    return request(settings, path, body, false)
  }
  return expectOk(res, 'qBittorrent')
}

async function login(settings: ConnectionSettings) {
  const url = baseUrl(settings)
  const res = await fetch(`${url}/api/v2/auth/login`, {
    method: 'POST',
    body: new URLSearchParams({ username: String(settings.username ?? ''), password: String(settings.password ?? '') }),
    headers: { Referer: url },
    signal: timeout()
  })
  await expectOk(res, 'qBittorrent sign-in')
  if ((await res.text()).trim() === 'Fails.') throw new Error('qBittorrent refused the user name or password')
  // Newer versions name the cookie after the port (QBT_SID_8080).
  const sid = res.headers.get('set-cookie')?.match(/\b(?:QBT_SID_\w+|SID)=[^;]+/)?.[0]
  if (sid) sessions.set(url, sid)
}

interface Info {
  hash: string
  state: string
  progress: number
  save_path?: string
  content_path?: string
  name?: string
}

const SEEDING = new Set(['uploading', 'stalledUP', 'queuedUP', 'forcedUP', 'checkingUP'])

export function toStatus(t: Info): DownloadStatus {
  const done = t.progress >= 1 || /UP$/.test(t.state)
  let state: DownloadStatus['state'] = done ? 'completed' : 'downloading'
  if (t.state === 'error' || t.state === 'missingFiles') state = 'failed'
  else if (!done && /^(paused|stopped)DL$/.test(t.state)) state = 'paused'
  else if (!done && /^queued/.test(t.state)) state = 'queued'
  return {
    ref: t.hash,
    state,
    progress: t.progress,
    outputPath: t.content_path || (t.save_path && t.name ? `${t.save_path.replace(/[\\/]+$/, '')}/${t.name}` : undefined),
    seeding: SEEDING.has(t.state),
    message: state === 'failed' ? `qBittorrent reports ${t.state}` : undefined
  }
}

export const client: DownloadClient = {
  async add(settings, req: AddRequest) {
    const tag = `bnx-${randomUUID().slice(0, 8)}`
    const form = new FormData()
    if (req.fileBase64) form.append('torrents', new Blob([Buffer.from(req.fileBase64, 'base64')]), 'release.torrent')
    else form.append('urls', req.release.magnet ?? req.release.downloadUrl ?? '')
    if (req.category) form.append('category', req.category)
    form.append('tags', tag)
    const res = await request(settings, '/torrents/add', form)
    const text = (await res.text()).trim()
    if (text === 'Fails.') throw new Error('qBittorrent did not accept the torrent')
    const known = req.release.infoHash ?? magnetHash(req.release.magnet)
    if (known) return { ref: known }
    // A .torrent link has no hash up front; the tag finds it once qBittorrent has read the file.
    for (let i = 0; i < 20; i++) {
      const list = (await (await request(settings, `/torrents/info?tag=${tag}`)).json()) as Info[]
      if (list[0]?.hash) return { ref: list[0].hash }
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error('qBittorrent took the torrent but never listed it')
  },
  async status(settings, refs) {
    if (!refs.length) return []
    const list = (await (await request(settings, `/torrents/info?hashes=${refs.join('|')}`)).json()) as Info[]
    const byHash = new Map(list.map((t) => [t.hash.toLowerCase(), t]))
    return refs.map((ref) => {
      const t = byHash.get(ref.toLowerCase())
      return t ? toStatus(t) : { ref, state: 'missing' as const }
    })
  },
  async remove(settings, ref, deleteData) {
    await request(settings, '/torrents/delete', new URLSearchParams({ hashes: ref, deleteFiles: String(deleteData) }))
  },
  async test(settings) {
    const version = (await (await request(settings, '/app/version')).text()).trim()
    return { ok: true, message: `qBittorrent ${version}` }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('download-client', client)
  }
}
export default plugin
