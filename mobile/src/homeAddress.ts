import type { BiblionoxClient } from '@biblionox/api-client'
import { uuid } from 'expo'
import { addNetworkStateListener, getNetworkStateAsync, NetworkStateType } from 'expo-network'
import * as SecureStore from 'expo-secure-store'
import { AppState } from 'react-native'
import { t } from './i18n'
import { hmacSha256 } from './hmac'
import { kv } from './storage'

/**
 * A second address for the same server, used on Wi-Fi when the server answers there. The same
 * address on somebody else's Wi-Fi can be somebody else's machine, so the sign-in goes there only
 * after it has given an answer that only this server can work out.
 */
const ADDRESS = 'session.home'
const KEY = 'biblionox.home-key'
/** At home an answer comes at once; anywhere else the app shouldn't be held up. */
export const WAIT_MS = 2500

interface Proof {
  user: string
  key: string
}

export const homeAddress = () => kv.get<string | null>(ADDRESS, null)

/** Whether the server at this address is the one the key came from. Sends no sign-in. */
export async function isOurs(address: string, proof: Proof, fetchImpl: typeof fetch = fetch, waitMs = WAIT_MS): Promise<boolean> {
  const question = uuid.v4().replace(/-/g, '')
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), waitMs)
  try {
    const res = await fetchImpl(new URL('/api/v2/auth/address/answer', address), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: proof.user, question }),
      signal: abort.signal
    })
    if (!res.ok) return false
    const { answer } = (await res.json()) as { answer?: unknown }
    return answer === hmacSha256(proof.key, `address|${question}`)
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** Keeps a home address, once the server there has shown it is this one. */
export async function saveHomeAddress(client: BiblionoxClient, address: string): Promise<void> {
  const proof = await client.addressKey()
  if (!(await isOurs(address, proof, undefined, 8000))) throw new Error(t('home.notThere'))
  await SecureStore.setItemAsync(KEY, JSON.stringify(proof))
  kv.set(ADDRESS, address)
  again?.()
}

export async function forgetHomeAddress(): Promise<void> {
  kv.remove(ADDRESS)
  await SecureStore.deleteItemAsync(KEY).catch(() => undefined)
  again?.()
}

/** A home address belongs to the account it was made for; signing in to another one drops it. */
export async function keepHomeAddressFor(userId: string): Promise<void> {
  if (!homeAddress()) return
  const kept = await SecureStore.getItemAsync(KEY).catch(() => null)
  if (!kept || (JSON.parse(kept) as Proof).user !== userId) await forgetHomeAddress()
}

/** Set while the app is following the network; looks again which address to use. */
let again: (() => void) | null = null

/**
 * Points the client at the home address or the usual one, now and whenever the network changes or
 * the app comes back to the front. Until that is settled the client's requests wait, and it stands
 * at the usual address, so nothing goes to an address left over from another network.
 */
export function followAddress(client: BiblionoxClient, usual: string, moved: () => void): () => void {
  let turn = 0
  let before = usual
  const look = () => {
    const mine = ++turn
    client.moveTo(usual)
    const settling = choose()
      .then((address) => {
        if (mine !== turn) return
        client.moveTo(address)
        if (address === before) return
        before = address
        moved()
      })
      .finally(() => {
        if (mine === turn) client.settling = undefined
      })
    client.settling = homeAddress() ? settling : undefined
  }
  const choose = async (): Promise<string> => {
    const home = homeAddress()
    if (!home) return usual
    try {
      if ((await getNetworkStateAsync()).type === NetworkStateType.CELLULAR) return usual
      const kept = await SecureStore.getItemAsync(KEY)
      return kept && (await isOurs(home, JSON.parse(kept) as Proof)) ? home : usual
    } catch {
      return usual
    }
  }
  again = look
  look()
  const network = addNetworkStateListener(look)
  const front = AppState.addEventListener('change', (to) => to === 'active' && look())
  return () => {
    turn++
    if (again === look) again = null
    client.settling = undefined
    network.remove()
    front.remove()
  }
}
