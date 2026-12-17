import { readFileSync } from 'node:fs'
import type { Express } from 'express'
import { APP_NAME } from '../meta.js'

interface Found {
  method: string
  path: string
  signedIn: boolean
  role: 'admin' | 'member' | null
}

/* eslint-disable @typescript-eslint/no-explicit-any -- Express keeps its route table untyped. */
const GUARDS = ['requireUser', 'adminOnly', 'memberOnly']
interface Guard {
  prefix: string
  name: string
}

/** Walks a router's layers in order. Guards added with router.use(path, ...) cover the routes after them under that path. */
function walk(stack: any[], prefix: string, inherited: Guard[], out: Found[]) {
  const guards = [...inherited]
  for (const layer of stack ?? []) {
    const raw = typeof layer.rawPath === 'string' && layer.rawPath !== '/' ? layer.rawPath : ''
    if (layer.route) {
      const paths: string[] = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path]
      const own = new Set((layer.route.stack ?? []).map((l: any) => l.name as string))
      for (const method of Object.keys(layer.route.methods ?? {})) {
        if (method === '_all') continue
        for (const p of paths) {
          if (typeof p !== 'string') continue
          const full = (prefix + p).replace(/\/+/g, '/')
          const names = new Set([...own, ...guards.filter((g) => full === g.prefix || full.startsWith(`${g.prefix}/`) || g.prefix === '').map((g) => g.name)])
          out.push({
            method,
            path: full,
            signedIn: names.has('requireUser'),
            role: names.has('adminOnly') ? 'admin' : names.has('memberOnly') ? 'member' : null
          })
        }
      }
    } else if (layer.handle?.stack) {
      walk(layer.handle.stack, prefix + raw, guards, out)
    } else if (GUARDS.includes(layer.name)) {
      guards.push({ prefix: (prefix + raw).replace(/\/+/g, '/').replace(/\/$/, ''), name: layer.name })
    }
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Every route of the app's own API (/api/v2), read from Express's route table. */
export function apiRoutes(app: Express): Found[] {
  const out: Found[] = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  walk((app as any).router?.stack ?? [], '', [], out)
  const seen = new Set<string>()
  return out
    .filter((r) => r.path.startsWith('/api/v2/') && !r.path.startsWith('/api/v2/koreader'))
    .filter((r) => (seen.has(`${r.method} ${r.path}`) ? false : (seen.add(`${r.method} ${r.path}`), true)))
    .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
}

const VERBS: Record<string, string> = { get: 'Get', post: 'Send', put: 'Set', patch: 'Change', delete: 'Remove' }
const words = (segment: string) => segment.replace(/[-_.]/g, ' ')

/** A short summary from the method and path, such as "Change admin libraries" for PATCH /admin/libraries/{id}. */
function summary(method: string, path: string) {
  const parts = path.replace('/api/v2/', '').split('/').filter((p) => !p.startsWith('{'))
  return `${VERBS[method] ?? method.toUpperCase()} ${parts.map(words).join(' ')}`.trim()
}

let version: string | null = null
function appVersion() {
  if (version) return version
  try {
    version = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: string }).version ?? '0.0.0'
  } catch {
    version = '0.0.0'
  }
  return version
}

/**
 * An OpenAPI 3.1 description of /api/v2, made from the live route table so it never drifts from
 * the code. It lists every path, method and who may call it; request and response bodies are
 * described as plain JSON objects.
 */
export function openApi(app: Express, serverUrl?: string) {
  const paths: Record<string, Record<string, unknown>> = {}
  const error = { $ref: '#/components/responses/Error' }
  for (const r of apiRoutes(app)) {
    const path = r.path.replace(/:(\w+)\??/g, '{$1}').replace(/\*\w*/g, '{rest}')
    const params = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }))
    const tag = path.split('/')[3] ?? 'api'
    const who = r.role === 'admin' ? 'Admins only.' : r.role === 'member' ? 'Members and admins (not guests).' : r.signedIn ? 'Anyone signed in.' : 'No sign-in needed.'
    const op: Record<string, unknown> = {
      tags: [tag],
      summary: summary(r.method, path),
      description: who,
      operationId: `${r.method}_${path.replace('/api/v2/', '').replace(/[{}]/g, '').replace(/[^\w]+/g, '_')}`,
      ...(params.length ? { parameters: params } : {}),
      ...(['post', 'put', 'patch'].includes(r.method) ? { requestBody: { required: false, content: { 'application/json': { schema: { type: 'object' } } } } } : {}),
      responses: {
        '200': { description: 'Done', content: { 'application/json': { schema: { type: 'object' } } } },
        '400': error,
        ...(r.signedIn ? { '401': error } : {}),
        ...(r.role ? { '403': error } : {}),
        '404': error
      },
      ...(r.signedIn ? {} : { security: [] })
    }
    paths[path] = { ...(paths[path] ?? {}), [r.method]: op }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: `${APP_NAME} API`,
      version: appVersion(),
      description:
        'The server API the web and phone apps use. Sign in with POST /api/v2/login for a session token, or make an API key under Account. Send either as "Authorization: Bearer <token>" or "X-Api-Key: <key>". Errors come back as {"error": "..."}.',
      license: { name: 'AGPL-3.0-only', identifier: 'AGPL-3.0-only' }
    },
    ...(serverUrl ? { servers: [{ url: serverUrl }] } : {}),
    security: [{ bearer: [] }, { apiKey: [] }],
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', description: 'A session token or an API key' },
        apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' }
      },
      responses: {
        Error: { description: 'Refused, with the reason', content: { 'application/json': { schema: { type: 'object', properties: { error: { type: 'string' } }, required: ['error'] } } } }
      }
    },
    paths
  }
}
