import type { AddRequest, ConnectionSettings, DownloadClient, DownloadStatus, Plugin, PluginManifest } from '@biblionox/sdk'
import { baseUrl, clientSettings, expectOk, timeout } from './client-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.nzbget',
  name: 'NZBGet',
  version: '1.0.0',
  sdk: 1,
  description: 'Sends NZB files to NZBGet over its JSON-RPC interface.',
  provides: ['download-client'],
  protocols: ['usenet'],
  permissions: ['network'],
  connectionSettings: clientSettings()
}

async function rpc<T>(settings: ConnectionSettings, method: string, params: unknown[] = []): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (settings.username) headers.Authorization = `Basic ${Buffer.from(`${settings.username}:${settings.password ?? ''}`).toString('base64')}`
  const res = await fetch(`${baseUrl(settings)}/jsonrpc`, { method: 'POST', headers, body: JSON.stringify({ method, params }), signal: timeout() })
  await expectOk(res, 'NZBGet')
  const body = (await res.json()) as { result: T; error?: { message: string } | null }
  if (body.error) throw new Error(`NZBGet said: ${body.error.message}`)
  return body.result
}

interface Group {
  NZBID: number
  Status: string
  FileSizeMB: number
  RemainingSizeMB: number
}
interface History {
  NZBID: number
  Status: string
  DestDir: string
  FinalDir?: string
}

export function fromGroup(g: Group): DownloadStatus {
  const progress = g.FileSizeMB ? 1 - g.RemainingSizeMB / g.FileSizeMB : 0
  return { ref: String(g.NZBID), state: g.Status === 'PAUSED' ? 'paused' : g.Status === 'QUEUED' ? 'queued' : 'downloading', progress }
}

export function fromHistory(h: History): DownloadStatus {
  const [main] = h.Status.split('/')
  if (main === 'SUCCESS' || (main === 'WARNING' && !/DAMAGED|REPAIRABLE/.test(h.Status))) return { ref: String(h.NZBID), state: 'completed', progress: 1, outputPath: h.FinalDir || h.DestDir }
  if (main === 'DELETED') return { ref: String(h.NZBID), state: 'missing' }
  return { ref: String(h.NZBID), state: 'failed', message: `NZBGet reports ${h.Status}` }
}

export const client: DownloadClient = {
  async add(settings, req: AddRequest) {
    const content = req.fileBase64 ?? req.release.downloadUrl ?? ''
    const id = await rpc<number>(settings, 'append', [`${req.release.title}.nzb`, content, req.category ?? '', 0, false, false, '', 0, 'SCORE', []])
    if (!id || id <= 0) throw new Error('NZBGet did not accept the NZB')
    return { ref: String(id) }
  },
  async status(settings, refs) {
    if (!refs.length) return []
    const groups = await rpc<Group[]>(settings, 'listgroups', [])
    const history = await rpc<History[]>(settings, 'history', [false])
    const g = new Map(groups.map((x) => [String(x.NZBID), x]))
    const h = new Map(history.map((x) => [String(x.NZBID), x]))
    return refs.map((ref) => (g.has(ref) ? fromGroup(g.get(ref)!) : h.has(ref) ? fromHistory(h.get(ref)!) : { ref, state: 'missing' as const }))
  },
  async remove(settings, ref, deleteData) {
    await rpc(settings, 'editqueue', [deleteData ? 'GroupFinalDelete' : 'GroupDelete', '', [Number(ref)]])
    await rpc(settings, 'editqueue', ['HistoryDelete', '', [Number(ref)]])
  },
  async test(settings) {
    return { ok: true, message: `NZBGet ${await rpc<string>(settings, 'version')}` }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('download-client', client)
  }
}
export default plugin
