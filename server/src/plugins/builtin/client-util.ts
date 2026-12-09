import type { SettingsSchema } from '@biblionox/sdk'

/** Settings most download clients share. */
export function clientSettings(extra: SettingsSchema['properties'] = {}, required: string[] = ['url']): SettingsSchema {
  return {
    type: 'object',
    properties: {
      url: { type: 'string', title: 'Address (for example http://localhost:8080)' },
      username: { type: 'string', title: 'User name' },
      password: { type: 'string', title: 'Password', secret: true },
      ...extra
    },
    required
  }
}

export function baseUrl(settings: Record<string, unknown>, field = 'url'): string {
  const url = String(settings[field] ?? '').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(url)) throw new Error('The address must start with http:// or https://')
  return url
}

export async function expectOk(res: Response, what: string) {
  if (res.ok) return res
  let detail = ''
  try {
    detail = (await res.text()).slice(0, 200)
  } catch {
    // No body.
  }
  throw new Error(`${what} answered ${res.status}${detail ? `: ${detail}` : ''}`)
}

export const timeout = (ms = 20_000) => AbortSignal.timeout(ms)

/** The info hash in a magnet link, lower case hex. Base32 hashes are converted. */
export function magnetHash(magnet?: string): string | undefined {
  const m = magnet && /xt=urn:btih:([a-z0-9]+)/i.exec(magnet)
  if (!m) return undefined
  const h = m[1]
  if (h.length === 40) return h.toLowerCase()
  if (h.length !== 32) return undefined
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of h.toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0')
  return (bits.match(/.{4}/g) ?? []).map((b) => parseInt(b, 2).toString(16)).join('')
}
