import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { assertPublicUrl, guardedFetch, isInnerAddress, publicLookup } from '../src/net/guard.js'

const server = createServer((req, res) => {
  if (req.url === '/hop') return void res.writeHead(302, { location: 'http://169.254.169.254/latest' }).end()
  res.end('inside')
})
let base = ''
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => void server.close())
afterEach(() => {
  process.env.ALLOW_PRIVATE_FETCH = 'on'
})

describe('address guard', () => {
  it('knows inner addresses from public ones', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.0.10', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:192.168.1.1', '0.0.0.0']) expect(isInnerAddress(a), a).toBe(true) // leak-scan:allow
    for (const a of ['8.8.8.8', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) expect(isInnerAddress(a), a).toBe(false)
  })

  it('refuses inner addresses, other schemes and redirects that lead inside', async () => {
    process.env.ALLOW_PRIVATE_FETCH = ''
    await expect(assertPublicUrl(`${base}/feed.xml`)).rejects.toThrow(/inside this network/)
    await expect(assertPublicUrl('http://localhost/feed.xml')).rejects.toThrow(/inside this network/)
    await expect(assertPublicUrl('http://[::1]/')).rejects.toThrow(/inside this network/)
    await expect(assertPublicUrl('http://nas.local/')).rejects.toThrow(/inside this network/)
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow(/Only web addresses/)
    await expect(assertPublicUrl('http://93.184.216.34/')).resolves.toBeUndefined()
    await expect(guardedFetch(`${base}/`)).rejects.toThrow(/inside this network/)
    // Allowed for this one call (an admin's own channel), but the hop to a different inner address is still followed under the same rule.
    expect(await (await guardedFetch(`${base}/`, {}, { allowPrivate: true })).text()).toBe('inside')
  })

  it('checks every hop of a redirect', async () => {
    process.env.ALLOW_PRIVATE_FETCH = ''
    const seen: string[] = []
    const hop = (async (u: string) => {
      seen.push(u)
      return new Response(null, { status: 302, headers: { location: 'http://192.168.1.1/admin' } }) // leak-scan:allow
    }) as typeof fetch
    await expect(guardedFetch('http://93.184.216.34/start', {}, { fetch: hop })).rejects.toThrow(/192\.168\.1\.1 is an address inside/)
    expect(seen).toEqual(['http://93.184.216.34/start'])
  })

  it('refuses, at the moment of connecting, a name that points inside', async () => {
    // What guardedFetch connects through: the address is checked by the same lookup that the
    // connection uses, so a name can't pass the check and then lead somewhere else.
    const answer = await new Promise<{ err: Error | null; address?: unknown }>((resolve) => publicLookup('localhost', { all: true }, (err, address) => resolve({ err, address })))
    expect(answer.err?.message).toMatch(/inside this network/)
    expect(answer.address).toBeUndefined()
  })

  it('lets everything through when ALLOW_PRIVATE_FETCH is on', async () => {
    expect(await (await guardedFetch(`${base}/`)).text()).toBe('inside')
  })
})
