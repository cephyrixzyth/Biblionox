import type { BiblionoxClient } from '@biblionox/api-client'
import * as SecureStore from 'expo-secure-store'
import { t } from './i18n'

/**
 * Headers a gateway in front of the server wants with every request, such as a service token. They
 * are secrets, so they are kept with the sign-in and go only to the server they were typed for.
 */
const KEY = 'biblionox.server-headers'

interface Kept {
  origin: string
  headers: Record<string, string>
}
let kept: Kept | null = null

/** Set by the app or by the phone itself; another value would break requests. */
const OWN = ['authorization', 'host', 'content-type', 'content-length', 'connection', 'transfer-encoding', 'accept-language']

const originOf = (address: string) => /^https?:\/\/[^/?#]+/i.exec(address)?.[0].toLowerCase() ?? ''

export const headersFor = (address: string): Record<string, string> => (kept && originOf(address) === kept.origin ? kept.headers : {})

export async function loadHeaders(): Promise<void> {
  try {
    const raw = await SecureStore.getItemAsync(KEY)
    kept = raw ? (JSON.parse(raw) as Kept) : null
  } catch {
    kept = null
  }
}

/** "Name: value" on each line. Throws with the line that isn't one. */
export function readHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!line) continue
    const m = /^([!#$%&'*+.^_`|~\w-]+)\s*:\s*([\x20-\x7e]+)$/.exec(line)
    if (!m) throw new Error(t('headers.bad', { line }))
    if (OWN.includes(m[1].toLowerCase())) throw new Error(t('headers.own', { name: m[1] }))
    out[m[1]] = m[2].trim()
  }
  return out
}

export const headersText = () => Object.entries(kept?.headers ?? {}).map(([name, value]) => `${name}: ${value}`).join('\n')

export async function saveHeaders(address: string, text: string): Promise<void> {
  const headers = readHeaders(text)
  kept = Object.keys(headers).length ? { origin: originOf(address), headers } : null
  if (kept) await SecureStore.setItemAsync(KEY, JSON.stringify(kept))
  else await SecureStore.deleteItemAsync(KEY)
}

/** A picture's address, with the headers it takes to load it. */
export function sourceOf(client: BiblionoxClient, uri: string) {
  const headers = client.headersFor(uri)
  return Object.keys(headers).length ? { uri, headers } : { uri }
}
