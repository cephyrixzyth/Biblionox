import type { DownloadStatus } from '@biblionox/sdk'
import { Op } from 'sequelize'
import { ClientConnection, Download } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { liveSettings } from './connections.js'
import { failDownload } from './engine.js'

/** A download a client doesn't list yet may still be on its way in. */
const GRACE_MS = 2 * 60_000

/**
 * Asks each download client how its downloads are doing. Returns the downloads that finished
 * (ready to import) and the wanted items to search again because their download failed.
 */
export async function checkDownloads(host: PluginHost) {
  const active = await Download.findAll({ where: { status: { [Op.in]: ['sent', 'downloading'] } } })
  const byClient = new Map<string, Download[]>()
  for (const d of active) byClient.set(d.get('clientId') as string, [...(byClient.get(d.get('clientId') as string) ?? []), d])
  const completed: { id: string; seeding: boolean }[] = []
  const research: string[] = []
  for (const [clientId, downloads] of byClient) {
    const client = await ClientConnection.findByPk(clientId)
    if (!client) {
      for (const d of downloads) {
        const w = await failDownload(d, 'The download client was removed', { blocklist: false })
        if (w) research.push(w)
      }
      continue
    }
    let statuses: DownloadStatus[]
    try {
      statuses = await host.invoke<DownloadStatus[]>(client.get('pluginId') as string, 'download-client', 'status', [await liveSettings(client), downloads.map((d) => d.get('ref'))])
      if (client.get('lastError')) {
        client.set('lastError', null)
        await client.save()
      }
    } catch (err) {
      client.set('lastError', err instanceof Error ? err.message : String(err))
      await client.save()
      continue
    }
    const byRef = new Map(statuses.map((s) => [s.ref, s]))
    for (const d of downloads) {
      const s = byRef.get(d.get('ref') as string)
      if (!s || s.state === 'missing') {
        if (Date.now() - new Date(d.get('createdAt') as Date).getTime() < GRACE_MS) continue
        const w = await failDownload(d, 'The download is gone from the download client', { blocklist: false })
        if (w) research.push(w)
      } else if (s.state === 'failed') {
        const w = await failDownload(d, s.message ?? 'The download client reported a failure')
        if (w) research.push(w)
      } else if (s.state === 'completed') {
        d.set({ status: 'completed', progress: 1, outputPath: s.outputPath ?? d.get('outputPath') })
        await d.save()
        completed.push({ id: d.get('id') as string, seeding: !!s.seeding })
      } else {
        d.set({ status: 'downloading', progress: s.progress ?? d.get('progress'), error: s.message ?? null })
        await d.save()
      }
    }
  }
  return { completed, research }
}
