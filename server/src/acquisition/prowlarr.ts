import { IndexerConnection } from '../model/index.js'
import { encrypt } from './secrets.js'

interface RemoteIndexer {
  id: number
  name: string
  protocol: 'torrent' | 'usenet'
  enable: boolean
}

/**
 * Copies the indexers set up in a Prowlarr server into indexer connections. Each one is reached
 * through Prowlarr's own Torznab or Newznab endpoint for it, so Prowlarr keeps handling logins
 * and site quirks. Running it again updates names and keys and adds new ones; nothing is removed.
 */
export async function syncProwlarr(url: string, apiKey: string) {
  const base = url.replace(/\/+$/, '')
  if (!/^https?:\/\//.test(base)) throw new Error('The Prowlarr address must start with http:// or https://')
  if (!apiKey) throw new Error('The Prowlarr API key is needed')
  const res = await fetch(`${base}/api/v1/indexer`, { headers: { 'X-Api-Key': apiKey }, signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`Prowlarr answered ${res.status}`)
  const remote = (await res.json()) as RemoteIndexer[]
  const existing = await IndexerConnection.findAll()
  let added = 0
  let updated = 0
  for (const r of remote) {
    if (!['torrent', 'usenet'].includes(r.protocol)) continue
    const endpoint = `${base}/${r.id}`
    const pluginId = r.protocol === 'torrent' ? 'builtin.torznab' : 'builtin.newznab'
    const match = existing.find((e) => (e.get('settings') as { url?: string }).url === endpoint)
    const settings = { ...((match?.get('settings') as object) ?? {}), url: endpoint, apiPath: '/api', apiKey: await encrypt(apiKey) }
    if (match) {
      match.set({ name: `${r.name} (Prowlarr)`, settings, pluginId })
      await match.save()
      updated++
    } else {
      await IndexerConnection.create({ name: `${r.name} (Prowlarr)`, pluginId, settings, enabled: r.enable })
      added++
    }
  }
  return { added, updated, total: remote.length }
}
