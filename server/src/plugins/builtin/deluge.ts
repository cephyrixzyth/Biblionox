import type { AddRequest, ConnectionSettings, DownloadClient, DownloadStatus, Plugin, PluginManifest } from '@biblionox/sdk'
import { baseUrl, expectOk, timeout } from './client-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.deluge',
  name: 'Deluge',
  version: '1.0.0',
  sdk: 1,
  description: 'Sends torrents to Deluge through its web interface.',
  provides: ['download-client'],
  protocols: ['torrent'],
  permissions: ['network'],
  connectionSettings: {
    type: 'object',
    properties: {
      url: { type: 'string', title: 'Web UI address (for example http://localhost:8112)' },
      password: { type: 'string', title: 'Web UI password', secret: true }
    },
    required: ['url']
  }
}

const cookies = new Map<string, string>()
let nextId = 1

async function call<T>(settings: ConnectionSettings, method: string, params: unknown[] = []): Promise<T> {
  const url = baseUrl(settings)
  const send = async () => {
    const cookie = cookies.get(url)
    const res = await fetch(`${url}/json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify({ method, params, id: nextId++ }),
      signal: timeout()
    })
    await expectOk(res, 'Deluge')
    const set = res.headers.get('set-cookie')?.match(/_session_id=[^;]+/)?.[0]
    if (set) cookies.set(url, set)
    return (await res.json()) as { result: T; error: { message: string; code: number } | null }
  }
  let body = await send()
  if (body.error?.code === 1 && method !== 'auth.login') {
    // Not signed in (or the session ran out).
    await signIn(settings)
    body = await send()
  }
  if (body.error && /^(core|label)\./.test(method) && (await attach(settings))) {
    // Signed in, but the web UI had let go of its daemon (either one was restarted): it knows
    // no daemon methods until it is attached again.
    body = await send()
  }
  if (body.error) throw new Error(`Deluge said: ${body.error.message}`)
  return body.result
}

/** Attaches the web UI to the first daemon it knows, unless it is attached already. Says whether it had to. */
async function attach(settings: ConnectionSettings): Promise<boolean> {
  if (await call<boolean>(settings, 'web.connected')) return false
  const hosts = await call<[string, ...unknown[]][]>(settings, 'web.get_hosts')
  if (!hosts.length) throw new Error('Deluge has no daemon to connect to')
  await call(settings, 'web.connect', [hosts[0][0]])
  return true
}

async function signIn(settings: ConnectionSettings) {
  const ok = await call<boolean>(settings, 'auth.login', [String(settings.password ?? '')])
  if (!ok) throw new Error('Deluge refused the password')
  // The web UI may not be attached to a daemon yet.
  await attach(settings)
}

interface Torrent {
  state: string
  progress: number
  save_path: string
  name: string
  is_finished: boolean
  message?: string
}

export function toStatus(ref: string, t: Torrent): DownloadStatus {
  const done = t.is_finished || t.progress >= 100
  let state: DownloadStatus['state'] = done ? 'completed' : t.state === 'Paused' ? 'paused' : t.state === 'Queued' ? 'queued' : 'downloading'
  if (t.state === 'Error') state = 'failed'
  return { ref, state, progress: t.progress / 100, outputPath: `${t.save_path.replace(/[\\/]+$/, '')}/${t.name}`, seeding: t.state === 'Seeding', message: t.state === 'Error' ? t.message : undefined }
}

export const client: DownloadClient = {
  async add(settings, req: AddRequest) {
    let hash: string | null
    if (req.fileBase64) hash = await call<string | null>(settings, 'core.add_torrent_file', ['release.torrent', req.fileBase64, {}])
    else if (req.release.magnet) hash = await call<string | null>(settings, 'core.add_torrent_magnet', [req.release.magnet, {}])
    else hash = await call<string | null>(settings, 'core.add_torrent_url', [req.release.downloadUrl, {}])
    if (!hash) throw new Error('Deluge did not add the torrent (it may already be there)')
    if (req.category) {
      try {
        await call(settings, 'label.set_torrent', [hash, req.category.toLowerCase()])
      } catch {
        // The Label plugin is optional in Deluge.
      }
    }
    return { ref: hash }
  },
  async status(settings, refs) {
    if (!refs.length) return []
    const out = await call<Record<string, Torrent>>(settings, 'core.get_torrents_status', [{ id: refs }, ['state', 'progress', 'save_path', 'name', 'is_finished', 'message']])
    return refs.map((ref) => (out[ref] ? toStatus(ref, out[ref]) : { ref, state: 'missing' as const }))
  },
  async remove(settings, ref, deleteData) {
    await call(settings, 'core.remove_torrent', [ref, deleteData])
  },
  async test(settings) {
    await signIn(settings)
    return { ok: true, message: 'Connected to Deluge' }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('download-client', client)
  }
}
export default plugin
