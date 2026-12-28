import type { DownloadStatus } from '@biblionox/sdk'
import { Op } from 'sequelize'
import { ClientConnection, Download } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { liveSettings } from './connections.js'
import { failDownload } from './engine.js'
import { stallHours } from './retry.js'

/** A download a client doesn't list yet may still be on its way in. */
const GRACE_MS = 2 * 60_000
/** Checks further apart than this mean nobody was watching, so the time between isn't counted. */
const WATCH_GAP_MS = 10 * 60_000

/**
 * Notes whether a download moved, and says whether it has sat still for too long. Waiting in the
 * client's queue, being paused by a person, and time the server or the client was away, are not counted.
 */
function stuck(d: Download, s: DownloadStatus, hours: number, now = Date.now()) {
  const seen = d.get('seenAt') as Date | null
  const watched = !!seen && now - new Date(seen).getTime() <= WATCH_GAP_MS
  const moved = s.progress === undefined || s.progress >= 1 || s.progress > (d.get('progress') as number)
  const since = d.get('progressAt') as Date | null
  d.set('seenAt', new Date(now))
  if (!since || !watched || moved || s.state === 'queued' || s.state === 'paused') {
    d.set('progressAt', new Date(now))
    return false
  }
  return hours > 0 && now - new Date(since).getTime() >= hours * 3_600_000
}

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
  const hours = await stallHours()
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
      } else if (stuck(d, s, hours)) {
        try {
          // It is unfinished, so its partial files go with it.
          await host.invoke(client.get('pluginId') as string, 'download-client', 'remove', [await liveSettings(client), d.get('ref'), true])
        } catch {
          // Gone from the client already.
        }
        const w = await failDownload(d, `No progress for ${hours} hour${hours === 1 ? '' : 's'}`)
        if (w) research.push(w)
      } else {
        d.set({ status: 'downloading', progress: s.progress ?? d.get('progress'), error: s.message ?? null })
        await d.save()
      }
    }
  }
  return { completed, research }
}
