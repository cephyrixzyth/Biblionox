import { lookup as lookupCb, type LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { Agent, fetch as pinnedFetch } from 'undici'

// Addresses that come from outside (a podcast feed, a free-book site, a metadata source, a
// person's own notification address) are fetched by the server, from inside the home network.
// Without a check, such an address could point at the router, a NAS page or another service on
// the same machine, and the server would fetch it on the sender's behalf.

const inner = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8], // leak-scan:allow (a reserved range, nobody's own address)
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12], // leak-scan:allow (a reserved range, nobody's own address)
  ['192.0.0.0', 24],
  ['192.168.0.0', 16], // leak-scan:allow (a reserved range, nobody's own address)
  ['198.18.0.0', 15],
  ['224.0.0.0', 3]
] as const)
  inner.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8]
] as const)
  inner.addSubnet(net, bits, 'ipv6')

/** True for loopback, private, link-local and other addresses that are not on the public internet. */
export function isInnerAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
  if (mapped) return inner.check(mapped[1], 'ipv4')
  const kind = isIP(address)
  if (!kind) return true
  return inner.check(address, kind === 6 ? 'ipv6' : 'ipv4')
}

/** ALLOW_PRIVATE_FETCH=on turns the check off, for a feed or site that really is on the home network. */
export const privateFetchAllowed = (env: NodeJS.ProcessEnv = process.env) => /^(on|true|1|yes)$/i.test(env.ALLOW_PRIVATE_FETCH ?? '')

export class InnerAddressError extends Error {
  constructor(host: string) {
    super(`${host} is an address inside this network, which the server doesn't fetch. Set ALLOW_PRIVATE_FETCH=on to allow it.`)
    this.name = 'BadInput'
  }
}

/** Throws unless the address is http(s) and its host is on the public internet. */
export async function assertPublicUrl(url: string | URL, options: { allowPrivate?: boolean } = {}): Promise<void> {
  const u = new URL(url)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw Object.assign(new Error('Only web addresses can be fetched'), { name: 'BadInput' })
  if (options.allowPrivate || privateFetchAllowed()) return
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) {
    if (isInnerAddress(host)) throw new InnerAddressError(u.hostname)
    return
  }
  if (/(^|\.)(localhost|local|internal|lan|home\.arpa)$/i.test(host)) throw new InnerAddressError(u.hostname)
  // A name that can't be looked up is left for fetch to fail on, with its own message.
  const found = await lookup(host, { all: true }).catch(() => [])
  if (found.some((a) => isInnerAddress(a.address))) throw new InnerAddressError(u.hostname)
}

/**
 * Looks a name up for a connection, and refuses it when any answer is an inner address. The
 * connection is made to the very address checked here, so a name that answers with a public
 * address for the check and an inner one a moment later gets nowhere.
 */
export function publicLookup(hostname: string, options: object, callback: (err: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void) {
  lookupCb(hostname, options, (err, address, family) => {
    if (err) return callback(err)
    const all = Array.isArray(address) ? address.map((a) => a.address) : [address as string]
    if (all.some(isInnerAddress)) return callback(new InnerAddressError(hostname))
    callback(null, address, family)
  })
}

const pinned = new Agent({ connect: { lookup: publicLookup as never } })

/**
 * fetch for an address from outside: every hop is checked, redirects included, so a public
 * address can't hand the server on to an inner one, and each connection goes to the address
 * that was checked.
 */
export async function guardedFetch(url: string | URL, init: RequestInit = {}, options: { allowPrivate?: boolean; maxHops?: number; /** Headers for this address only, asked for again at every redirect. */ headersFor?: (url: string) => Record<string, string>; /** Stands in for the network in tests. */ fetch?: typeof fetch } = {}): Promise<Response> {
  let current = new URL(url).toString()
  const base = init
  const { headersFor } = options
  for (let hop = 0; hop <= (options.maxHops ?? 5); hop++) {
    await assertPublicUrl(current, options)
    if (headersFor) init = { ...init, headers: { ...(base.headers as Record<string, string>), ...headersFor(current) } }
    const open = options.allowPrivate || privateFetchAllowed()
    const res = options.fetch
      ? await options.fetch(current, { ...init, redirect: 'manual' })
      : open
      ? await fetch(current, { ...init, redirect: 'manual' })
      : ((await pinnedFetch(current, { ...(init as object), redirect: 'manual', dispatcher: pinned }).catch((err: unknown) => {
          // undici wraps the refusal from the lookup; hand back the plain reason.
          const cause = (err as { cause?: unknown })?.cause
          throw cause instanceof InnerAddressError ? cause : err
        })) as unknown as Response)
    if (![301, 302, 303, 307, 308].includes(res.status)) return res
    const to = res.headers.get('location')
    if (!to) return res
    await res.body?.cancel().catch(() => undefined)
    current = new URL(to, current).toString()
    // As browsers do: a 303, or a 301/302 after a POST, carries on as a GET without the body.
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && (init.method ?? 'GET').toUpperCase() === 'POST')) init = { ...init, method: 'GET', body: undefined }
  }
  throw new Error('Too many redirects')
}
