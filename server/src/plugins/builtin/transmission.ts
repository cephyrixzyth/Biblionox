import type { AddRequest, ConnectionSettings, DownloadClient, DownloadStatus, Plugin, PluginManifest } from '@biblionox/sdk'
import { baseUrl, clientSettings, expectOk, timeout } from './client-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.transmission',
  name: 'Transmission',
  version: '1.0.0',
  sdk: 1,
  description: 'Sends torrents to Transmission over its RPC interface.',
  provides: ['download-client'],
  protocols: ['torrent'],
  permissions: ['network'],
  connectionSettings: clientSettings({
    rpcPath: { type: 'string', title: 'RPC path', default: '/transmission/rpc' },
    downloadDir: { type: 'string', title: 'Download folder (optional, as Transmission sees it)' }
  })
}

const sessionIds = new Map<string, string>()

async function rpc<T>(settings: ConnectionSettings, method: string, args: Record<string, unknown> = {}, retry = true): Promise<T> {
  const url = baseUrl(settings) + String(settings.rpcPath || '/transmission/rpc')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const sid = sessionIds.get(url)
  if (sid) headers['X-Transmission-Session-Id'] = sid
  if (settings.username) headers.Authorization = `Basic ${Buffer.from(`${settings.username}:${settings.password ?? ''}`).toString('base64')}`
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ method, arguments: args }), signal: timeout() })
  if (res.status === 409 && retry) {
    // Transmission hands out a session id on the first call; every call after must send it.
    const next = res.headers.get('x-transmission-session-id')
    if (next) sessionIds.set(url, next)
    return rpc(settings, method, args, false)
  }
  await expectOk(res, 'Transmission')
  const body = (await res.json()) as { result: string; arguments: T }
  if (body.result !== 'success') throw new Error(`Transmission said: ${body.result}`)
  return body.arguments
}

interface Torrent {
  hashString: string
  status: number
  percentDone: number
  leftUntilDone: number
  downloadDir: string
  name: string
  error: number
  errorString: string
}

export function toStatus(t: Torrent): DownloadStatus {
  const done = t.leftUntilDone === 0 && t.percentDone >= 1
  let state: DownloadStatus['state'] = done ? 'completed' : t.status === 0 ? 'paused' : t.status === 3 ? 'queued' : 'downloading'
  if (t.error === 3) state = 'failed' // Local error: disk full, files gone.
  return {
    ref: t.hashString,
    state,
    progress: t.percentDone,
    outputPath: `${t.downloadDir.replace(/[\\/]+$/, '')}/${t.name}`,
    seeding: t.status === 5 || t.status === 6,
    message: t.errorString || undefined
  }
}

export const client: DownloadClient = {
  async add(settings, req: AddRequest) {
    const args: Record<string, unknown> = req.fileBase64 ? { metainfo: req.fileBase64 } : { filename: req.release.magnet ?? req.release.downloadUrl }
    if (settings.downloadDir) args['download-dir'] = settings.downloadDir
    if (req.category) args.labels = [req.category]
    const out = await rpc<{ 'torrent-added'?: { hashString: string }; 'torrent-duplicate'?: { hashString: string } }>(settings, 'torrent-add', args)
    const t = out['torrent-added'] ?? out['torrent-duplicate']
    if (!t) throw new Error('Transmission did not add the torrent')
    return { ref: t.hashString }
  },
  async status(settings, refs) {
    if (!refs.length) return []
    const fields = ['hashString', 'status', 'percentDone', 'leftUntilDone', 'downloadDir', 'name', 'error', 'errorString']
    const out = await rpc<{ torrents: Torrent[] }>(settings, 'torrent-get', { ids: refs, fields })
    const byHash = new Map(out.torrents.map((t) => [t.hashString.toLowerCase(), t]))
    return refs.map((ref) => {
      const t = byHash.get(ref.toLowerCase())
      return t ? toStatus(t) : { ref, state: 'missing' as const }
    })
  },
  async remove(settings, ref, deleteData) {
    await rpc(settings, 'torrent-remove', { ids: [ref], 'delete-local-data': deleteData })
  },
  async test(settings) {
    const s = await rpc<{ version?: string }>(settings, 'session-get', { fields: ['version'] })
    return { ok: true, message: `Transmission ${s.version ?? ''}`.trim() }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('download-client', client)
  }
}
export default plugin
