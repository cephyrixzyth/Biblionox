import { randomBytes } from 'node:crypto'
import { SourceConnection } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { sniffImage } from './download.js'
import { callSource } from './sources.js'

/**
 * Covers from sources go through the server: the browser may not reach the source (an extension
 * host on an inner network) and some need the plugin's sign-in. Each cover address a plugin
 * hands out gets a random token; only those addresses can be fetched through the proxy.
 */
const MAX = 20_000
const byToken = new Map<string, { connectionId: string; url: string }>()
const byUrl = new Map<string, string>()

export function coverToken(connectionId: string, url: string | null | undefined): string | null {
  if (!url) return null
  const key = `${connectionId}|${url}`
  const existing = byUrl.get(key)
  if (existing) return existing
  const token = randomBytes(18).toString('base64url')
  byToken.set(token, { connectionId, url })
  byUrl.set(key, token)
  if (byToken.size > MAX) {
    const [oldest, entry] = byToken.entries().next().value as [string, { connectionId: string; url: string }]
    byToken.delete(oldest)
    byUrl.delete(`${entry.connectionId}|${entry.url}`)
  }
  return token
}

/** The address the web app uses for a source cover. */
export const coverPath = (connectionId: string, url: string | null | undefined) => {
  const token = coverToken(connectionId, url)
  return token ? `/api/v2/comics/covers/${token}` : null
}

export async function fetchCover(host: PluginHost, token: string): Promise<{ data: Buffer; mime: string } | null> {
  const entry = byToken.get(token)
  if (!entry) return null
  const connection = await SourceConnection.findByPk(entry.connectionId)
  if (!connection) return null
  let data: Buffer
  let mime: string
  try {
    const img = await callSource<{ dataBase64: string; mime: string }>(host, connection, 'image', entry.url)
    data = Buffer.from(img.dataBase64, 'base64')
    mime = img.mime
  } catch (err) {
    if (!/does not implement/.test((err as Error).message)) throw err
    if (!/^https?:\/\//i.test(entry.url)) return null
    const res = await fetch(entry.url, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok) return null
    data = Buffer.from(await res.arrayBuffer())
    mime = (res.headers.get('content-type') ?? '').split(';')[0]
  }
  const ext = sniffImage(data)
  if (!ext) return null
  return { data, mime: mime.startsWith('image/') ? mime : `image/${ext === 'jpg' ? 'jpeg' : ext}` }
}
