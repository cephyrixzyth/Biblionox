// The part of a plugin's runtime that is the same wherever the plugin runs: in a worker thread
// (built-in plugins) or in its own locked-down process (everything else).
import { pathToFileURL } from 'node:url'
import type { ExtensionPoint, Plugin, PluginApi } from '@biblionox/sdk'

export interface PluginData {
  entry: string
  permissions: string[]
  settings: Record<string, unknown>
}

export interface HostPort {
  post(message: unknown): void
  onMessage(handler: (message: Invoke) => void): void
}

interface Invoke {
  kind: string
  id: number
  point: ExtensionPoint
  method: string
  args: unknown[]
  settings?: Record<string, unknown>
}

type Impl = Record<string, (...args: unknown[]) => unknown>

export async function runPlugin(port: HostPort, data: PluginData) {
  const implementations = new Map<ExtensionPoint, Impl>()
  const api: PluginApi = {
    log(level, message) {
      port.post({ kind: 'log', level, message: String(message).slice(0, 2000) })
    },
    register<T>(point: ExtensionPoint, implementation: T) {
      implementations.set(point, implementation as Impl)
    },
    settings() {
      return { ...data.settings }
    }
  }

  port.onMessage(async (msg) => {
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
      port.post({ kind: 'result', id: msg.id, ok: true, result })
    } catch (err) {
      port.post({ kind: 'result', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  })

  try {
    const mod = (await import(pathToFileURL(data.entry).href)) as { default?: Plugin }
    if (!mod.default || typeof mod.default.register !== 'function') throw new Error('Plugin entry must export default { register(api) }')
    await mod.default.register(api)
    port.post({ kind: 'ready', points: [...implementations.keys()] })
  } catch (err) {
    port.post({ kind: 'load-error', error: err instanceof Error ? err.message : String(err) })
  }
}

/** Without the network permission, fetch is closed off. */
export function closeFetch() {
  const blocked = async () => {
    throw new Error('This plugin does not have the network permission')
  }
  globalThis.fetch = blocked as typeof fetch
}
