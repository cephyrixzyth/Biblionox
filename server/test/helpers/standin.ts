import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface StandInRequest {
  method: string
  path: string
  query: URLSearchParams
  headers: IncomingMessage['headers']
  body: string
  json: () => unknown
}

export type Handler = (req: StandInRequest) => { status?: number; body?: unknown; headers?: Record<string, string> } | undefined

/** A local HTTP server that answers like a web service, for plugin tests that can't reach it. */
export async function standIn(handler: Handler): Promise<{ url: string; requests: StandInRequest[]; close: () => Promise<void>; server: Server }> {
  const requests: StandInRequest[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://x')
      const r: StandInRequest = { method: req.method ?? 'GET', path: u.pathname, query: u.searchParams, headers: req.headers, body, json: () => JSON.parse(body || 'null') }
      requests.push(r)
      let out: ReturnType<Handler>
      try {
        out = handler(r)
      } catch (err) {
        out = { status: 500, body: { error: String(err) } }
      }
      if (!out) out = { status: 404, body: { error: 'not found' } }
      res.writeHead(out.status ?? 200, { 'Content-Type': 'application/json', ...(out.headers ?? {}) })
      res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body ?? {}))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, requests, server, close: () => new Promise((resolve) => server.close(() => resolve())) }
}
