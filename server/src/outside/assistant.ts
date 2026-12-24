import express, { type Request, type Response, type Router } from 'express'
import { insideCall, requestToken } from '../auth/index.js'
import { APP_NAME } from '../meta.js'
import { outsideAuth } from './auth.js'
import { resourceMetadataUrl } from './assistant-sign-in.js'
import { ASSISTANT_TOOLS, type ToolCall } from './assistant-tools.js'

/**
 * A Model Context Protocol server, so an AI assistant can look things up in the library and
 * keep the person's reading journal. It speaks the protocol's HTTP transport without sessions:
 * every message is one POST and gets one JSON answer.
 *
 * Tools do nothing of their own. Each one calls this server's own API as the signed-in person,
 * so an assistant can see and do exactly what that person's API key can, and nothing else:
 * their libraries, age limit and hidden tags, read-only keys, roles, kids mode and request quota.
 */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

interface RpcMessage {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: Record<string, unknown>
}

const result = (id: unknown, value: unknown) => ({ jsonrpc: '2.0', id, result: value })
const failure = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

/** Calls this server's own API as the person the assistant is signed in as. */
function ownApi(req: Request): ToolCall {
  const socket = req.socket
  const host = socket.localFamily === 'IPv6' ? `[${socket.localAddress}]` : socket.localAddress
  const token = requestToken(req)!
  return async (method, path, body) => {
    const res = await fetch(`http://${host}:${socket.localPort}/api/v2${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...insideCall('assistants'), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000)
    })
    const text = await res.text()
    let data: unknown
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    if (!res.ok) {
      const said = data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string' ? (data as { error: string }).error : res.status === 401 ? 'Not signed in' : `The server answered ${res.status}`
      throw new Error(said)
    }
    return data
  }
}

async function answer(req: Request, message: RpcMessage): Promise<object | null> {
  const { id, method, params } = message
  if (message.jsonrpc !== '2.0' || typeof method !== 'string') return failure(id, -32600, 'Not a JSON-RPC 2.0 request')
  // Notifications (no id) and the client's own answers need no reply.
  if (id === undefined || id === null) return null
  const readOnly = !!req.apiKey?.get('readOnly')
  switch (method) {
    case 'initialize': {
      const asked = typeof params?.protocolVersion === 'string' ? params.protocolVersion : ''
      return result(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: APP_NAME.toLowerCase(), title: `${APP_NAME} library`, version: '1.0.0' },
        instructions:
          `This is ${req.user!.get('username')}'s ${APP_NAME} library: ebooks, audiobooks, comics, podcasts and physical books, with their reading progress, ratings, shelves and highlights. ` +
          'Find books with search_library or list_books before answering questions about what they own or have read. Book, author, series and shelf ids come from those results.' +
          (readOnly ? ' This sign-in can only read.' : '')
      })
    }
    case 'ping':
      return result(id, {})
    case 'tools/list':
      return result(id, {
        // A read-only key isn't offered tools that could only fail.
        tools: ASSISTANT_TOOLS.filter((t) => !readOnly || !t.writes).map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: { type: 'object', properties: t.input, required: t.required ?? [], additionalProperties: false },
          annotations: { title: t.title, readOnlyHint: !t.writes, destructiveHint: false, idempotentHint: !t.writes || t.idempotent === true, openWorldHint: t.openWorld === true }
        }))
      })
    case 'tools/call': {
      const tool = ASSISTANT_TOOLS.find((t) => t.name === params?.name)
      if (!tool) return failure(id, -32602, `Unknown tool: ${String(params?.name)}`)
      const args = (params?.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>
      try {
        if (tool.writes && readOnly) throw new Error('This API key can only read')
        for (const key of tool.required ?? []) if (args[key] === undefined || args[key] === null || args[key] === '') throw new Error(`${key} is needed`)
        const value = await tool.run(args, ownApi(req))
        return result(id, { content: [{ type: 'text', text: JSON.stringify(value, null, 1) }], structuredContent: value, isError: false })
      } catch (err) {
        // What went wrong goes to the assistant as the tool's answer, so it can try something else.
        return result(id, { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true })
      }
    }
    default:
      return failure(id, -32601, `Method not found: ${method}`)
  }
}

export function assistantRouter(): Router {
  const r = express.Router()
  const refuse = (res: Response, status: number, message: string) => void res.status(status).json(failure(null, -32000, message))
  // A 401 tells the assistant where to learn how to sign in, for those that can't be given a key.
  const challenge = (req: Request) => `Bearer resource_metadata="${resourceMetadataUrl(req)}", scope="read write"`
  r.use(outsideAuth({ api: 'assistants', refuse, readsOnly: () => true, challenge }))
  r.post('/', express.json({ limit: '1mb' }), async (req, res, next) => {
    try {
      const body: unknown = req.body
      const batch = Array.isArray(body)
      const messages = (batch ? body : [body]) as RpcMessage[]
      if (!messages.length || messages.some((m) => !m || typeof m !== 'object')) return void res.status(400).json(failure(null, -32600, 'Send a JSON-RPC message'))
      const answers: object[] = []
      for (const m of messages) {
        const a = await answer(req, m)
        if (a) answers.push(a)
      }
      if (!answers.length) return void res.status(202).end()
      res.json(batch ? answers : answers[0])
    } catch (err) {
      next(err)
    }
  })
  // No stream of server messages and no sessions to end.
  r.all('/', (_req, res) => void res.status(405).set('Allow', 'POST').json(failure(null, -32000, 'Only POST is used here')))
  return r
}
