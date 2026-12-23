import type { AddRequest, ConnectionSettings, DownloadClient, DownloadStatus, Plugin, PluginManifest } from '@biblionox/sdk'
import { baseUrl, expectOk, timeout } from './client-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.sabnzbd',
  name: 'SABnzbd',
  version: '1.0.0',
  sdk: 1,
  description: 'Sends NZB files to SABnzbd and follows them through its queue and history.',
  provides: ['download-client'],
  protocols: ['usenet'],
  permissions: ['network'],
  connectionSettings: {
    type: 'object',
    properties: {
      url: { type: 'string', title: 'Address (for example http://localhost:8080)' },
      apiKey: { type: 'string', title: 'API key', secret: true }
    },
    required: ['url', 'apiKey']
  }
}

async function api<T>(settings: ConnectionSettings, params: Record<string, string>, body?: FormData): Promise<T> {
  const url = new URL(`${baseUrl(settings)}/api`)
  for (const [k, v] of Object.entries({ ...params, apikey: String(settings.apiKey ?? ''), output: 'json' })) url.searchParams.set(k, v)
  const res = await fetch(url, { method: body ? 'POST' : 'GET', body, signal: timeout() })
  await expectOk(res, 'SABnzbd')
  const out = (await res.json()) as T & { status?: boolean; error?: string }
  if (out.status === false || out.error) throw new Error(`SABnzbd said: ${out.error ?? 'request failed'}`)
  return out
}

interface QueueSlot {
  nzo_id: string
  status: string
  percentage: string
}
interface HistorySlot {
  nzo_id: string
  status: string
  storage: string
  fail_message?: string
}

export function fromQueue(s: QueueSlot): DownloadStatus {
  return { ref: s.nzo_id, state: s.status === 'Paused' ? 'paused' : s.status === 'Queued' ? 'queued' : 'downloading', progress: Number(s.percentage) / 100 }
}

export function fromHistory(s: HistorySlot): DownloadStatus {
  if (s.status === 'Completed') return { ref: s.nzo_id, state: 'completed', progress: 1, outputPath: s.storage }
  if (s.status === 'Failed') return { ref: s.nzo_id, state: 'failed', message: s.fail_message || 'SABnzbd could not finish the download' }
  // Verifying, repairing, extracting, moving: still working on it.
  return { ref: s.nzo_id, state: 'downloading', progress: 1 }
}

export const client: DownloadClient = {
  async add(settings, req: AddRequest) {
    const name = req.release.title
    let out: { nzo_ids?: string[] }
    if (req.fileBase64) {
      const form = new FormData()
      form.append('name', new Blob([Buffer.from(req.fileBase64, 'base64')], { type: 'application/x-nzb' }), `${name}.nzb`)
      out = await api(settings, { mode: 'addfile', nzbname: name, ...(req.category ? { cat: req.category } : {}) }, form)
    } else {
      out = await api(settings, { mode: 'addurl', name: req.release.downloadUrl ?? '', nzbname: name, ...(req.category ? { cat: req.category } : {}) })
    }
    const id = out.nzo_ids?.[0]
    if (!id) throw new Error('SABnzbd did not return a job id')
    return { ref: id }
  },
  async status(settings, refs) {
    if (!refs.length) return []
    const queue = await api<{ queue: { slots: QueueSlot[] } }>(settings, { mode: 'queue', limit: '500' })
    const history = await api<{ history: { slots: HistorySlot[] } }>(settings, { mode: 'history', limit: '500' })
    const q = new Map(queue.queue.slots.map((s) => [s.nzo_id, s]))
    const h = new Map(history.history.slots.map((s) => [s.nzo_id, s]))
    return refs.map((ref) => (h.has(ref) ? fromHistory(h.get(ref)!) : q.has(ref) ? fromQueue(q.get(ref)!) : { ref, state: 'missing' as const }))
  },
  async remove(settings, ref, deleteData) {
    const del = { name: 'delete', value: ref, del_files: deleteData ? '1' : '0' }
    // The job is in one list or the other; a refusal from the list it isn't in doesn't stop the other.
    const tries = await Promise.allSettled([api(settings, { mode: 'queue', ...del }), api(settings, { mode: 'history', ...del })])
    const failed = tries.filter((t): t is PromiseRejectedResult => t.status === 'rejected')
    if (failed.length === tries.length) throw failed[0].reason
  },
  async test(settings) {
    const v = await api<{ version: string }>(settings, { mode: 'version' })
    return { ok: true, message: `SABnzbd ${v.version}` }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('download-client', client)
  }
}
export default plugin
