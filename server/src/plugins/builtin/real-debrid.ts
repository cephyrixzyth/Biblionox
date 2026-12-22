import { createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { AddRequest, ConnectionSettings, DownloadClient, DownloadStatus, Plugin, PluginManifest } from '@biblionox/sdk'
import { expectOk, timeout } from './client-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.real-debrid',
  name: 'Real-Debrid',
  version: '1.0.0',
  sdk: 1,
  description: 'Hands torrents to Real-Debrid, then downloads the finished files into a local folder.',
  provides: ['download-client'],
  protocols: ['torrent'],
  permissions: ['network', 'files:write'],
  connectionSettings: {
    type: 'object',
    properties: {
      apiToken: { type: 'string', title: 'API token', secret: true },
      downloadDir: { type: 'string', title: 'Folder to save finished downloads in (on this server)' },
      apiUrl: { type: 'string', title: 'API address', default: 'https://api.real-debrid.com/rest/1.0' }
    },
    required: ['apiToken', 'downloadDir']
  }
}

const MARKER = '.biblionox-complete'
const fetching = new Map<string, Promise<void>>()
const failures = new Map<string, string>()

async function call<T>(settings: ConnectionSettings, p: string, init: { method?: string; body?: BodyInit } = {}): Promise<T> {
  const base = String(settings.apiUrl || 'https://api.real-debrid.com/rest/1.0').replace(/\/+$/, '')
  const res = await fetch(base + p, { method: init.method ?? 'GET', body: init.body, headers: { Authorization: `Bearer ${settings.apiToken}` }, signal: timeout(30_000) })
  await expectOk(res, 'Real-Debrid')
  const text = await res.text()
  return (text ? JSON.parse(text) : undefined) as T
}

interface Info {
  id: string
  filename: string
  status: string
  progress: number
  links: string[]
}

// The name comes from the torrent, so it is not allowed to be ".." or to start with a dot.
export const folderName = (name: string) => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/^[.\s]+/, '').trim().slice(0, 150) || 'download' // eslint-disable-line no-control-regex

async function fetchFiles(settings: ConnectionSettings, info: Info, dir: string) {
  mkdirSync(dir, { recursive: true })
  for (const link of info.links) {
    const un = await call<{ download: string; filename: string }>(settings, '/unrestrict/link', { method: 'POST', body: new URLSearchParams({ link }) })
    const res = await fetch(un.download)
    await expectOk(res, 'Real-Debrid download')
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(path.join(dir, folderName(un.filename))))
  }
  writeFileSync(path.join(dir, MARKER), new Date().toISOString())
}

export const client: DownloadClient = {
  async add(settings, req: AddRequest) {
    let added: { id: string }
    if (req.fileBase64) added = await call(settings, '/torrents/addTorrent', { method: 'PUT', body: Buffer.from(req.fileBase64, 'base64') })
    else if (req.release.magnet) added = await call(settings, '/torrents/addMagnet', { method: 'POST', body: new URLSearchParams({ magnet: req.release.magnet }) })
    else throw new Error('Real-Debrid needs a magnet link or a .torrent file')
    await call(settings, `/torrents/selectFiles/${added.id}`, { method: 'POST', body: new URLSearchParams({ files: 'all' }) })
    return { ref: added.id }
  },
  async status(settings, refs) {
    const out: DownloadStatus[] = []
    for (const ref of refs) {
      let info: Info
      try {
        info = await call<Info>(settings, `/torrents/info/${ref}`)
      } catch (err) {
        if (/answered 404/.test(String(err))) {
          out.push({ ref, state: 'missing' })
          continue
        }
        throw err
      }
      if (['error', 'virus', 'dead', 'magnet_error'].includes(info.status)) {
        out.push({ ref, state: 'failed', message: `Real-Debrid reports ${info.status}` })
        continue
      }
      if (info.status !== 'downloaded') {
        out.push({ ref, state: info.status === 'queued' ? 'queued' : 'downloading', progress: (info.progress ?? 0) / 200 })
        continue
      }
      // Real-Debrid has it; now it comes down to this server.
      const dir = path.join(String(settings.downloadDir), folderName(info.filename || ref))
      if (existsSync(path.join(dir, MARKER))) {
        out.push({ ref, state: 'completed', progress: 1, outputPath: dir })
        continue
      }
      if (failures.has(ref)) {
        out.push({ ref, state: 'failed', message: failures.get(ref) })
        continue
      }
      if (!fetching.has(ref)) {
        fetching.set(
          ref,
          fetchFiles(settings, info, dir)
            .catch((err) => void failures.set(ref, `Saving the files failed: ${err instanceof Error ? err.message : err}`))
            .finally(() => fetching.delete(ref))
        )
      }
      out.push({ ref, state: 'downloading', progress: 0.75 })
    }
    return out
  },
  async remove(settings, ref) {
    await call(settings, `/torrents/delete/${ref}`, { method: 'DELETE' })
  },
  async test(settings) {
    const user = await call<{ type?: string }>(settings, '/user')
    return { ok: true, message: `Real-Debrid account (${user.type ?? 'unknown'} plan)` }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('download-client', client)
  }
}
export default plugin
