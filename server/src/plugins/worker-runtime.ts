// Runs one plugin inside a worker thread. The host talks to it only through messages.
// A worker thread keeps a plugin's crashes, memory use and hangs away from the server, but it is
// not a security boundary: plugin code can still import Node's own modules. Plugins are trusted code.
import { pathToFileURL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'
import type { ExtensionPoint, Plugin, PluginApi } from '@biblionox/sdk'

interface Data {
  entry: string
  permissions: string[]
  settings: Record<string, unknown>
}

type Impl = Record<string, (...args: unknown[]) => unknown>

const port = parentPort!
const data = workerData as Data
const implementations = new Map<ExtensionPoint, Impl>()

if (!data.permissions.includes('network')) {
  // Without the network permission, the SDK's fetch is closed off.
  const blocked = async () => {
    throw new Error('This plugin does not have the network permission')
  }
  globalThis.fetch = blocked as typeof fetch
}

const api: PluginApi = {
  log(level, message) {
    port.postMessage({ kind: 'log', level, message: String(message).slice(0, 2000) })
  },
  register<T>(point: ExtensionPoint, implementation: T) {
    implementations.set(point, implementation as Impl)
  },
  settings() {
    return { ...data.settings }
  }
}

port.on('message', async (msg: { kind: string; id: number; point: ExtensionPoint; method: string; args: unknown[]; settings?: Record<string, unknown> }) => {
  if (msg.kind === 'settings' && msg.settings) {
    data.settings = msg.settings
    return
  }
  if (msg.kind !== 'invoke') return
  try {
    const impl = implementations.get(msg.point)
    const fn = impl?.[msg.method]
    if (typeof fn !== 'function') throw new Error(`Plugin does not implement ${msg.point}.${msg.method}`)
    const result = await fn.apply(impl, msg.args)
    port.postMessage({ kind: 'result', id: msg.id, ok: true, result })
  } catch (err) {
    port.postMessage({ kind: 'result', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) })
  }
})

try {
  const mod = (await import(pathToFileURL(data.entry).href)) as { default?: Plugin }
  if (!mod.default || typeof mod.default.register !== 'function') throw new Error('Plugin entry must export default { register(api) }')
  await mod.default.register(api)
  port.postMessage({ kind: 'ready', points: [...implementations.keys()] })
} catch (err) {
  port.postMessage({ kind: 'load-error', error: err instanceof Error ? err.message : String(err) })
}
