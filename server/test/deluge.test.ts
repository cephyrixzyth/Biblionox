import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { client } from '../src/plugins/builtin/deluge.js'

// A stand-in for Deluge's web interface: it knows daemon methods only while attached to a daemon.
let server: Server
let url = ''
let attached = false
const calls: string[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      const { method, id } = JSON.parse(raw) as { method: string; id: number }
      calls.push(method)
      const answer = (result: unknown, error: unknown = null) => res.end(JSON.stringify({ id, result, error }))
      if (method === 'auth.login') return answer(true)
      if (method === 'web.connected') return answer(attached)
      if (method === 'web.get_hosts') return answer([['host-1', '127.0.0.1', 58846, 'localclient']])
      if (method === 'web.connect') {
        attached = true
        return answer(null)
      }
      if (!attached) return answer(null, { message: 'Unknown method', code: 2 })
      if (method === 'core.add_torrent_magnet') return answer('abc123')
      answer(null, { message: 'Unknown method', code: 2 })
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

describe('Deluge', () => {
  it('attaches the web interface to its daemon again when it has let go', async () => {
    const add = () => client.add({ url, password: 'x' }, { release: { magnet: 'magnet:?xt=urn:btih:abc123' } } as never)
    expect((await add()).ref).toBe('abc123')
    // The daemon restarts: still signed in, but no daemon methods until attached again.
    attached = false
    calls.length = 0
    expect((await add()).ref).toBe('abc123')
    expect(calls).toEqual(['core.add_torrent_magnet', 'web.connected', 'web.get_hosts', 'web.connect', 'core.add_torrent_magnet'])
  })
})
