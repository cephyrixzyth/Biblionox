// Runs one plugin that did not ship with the server, in a process of its own. The host starts
// this process with Node's permission model on, so the operating-system side is closed first:
//   - files: only the plugin's own folder can be read, and nothing written, unless the admin
//     granted files:read or files:write;
//   - no other programs, worker threads or native add-ons can be started;
//   - the server's environment variables (database password, secrets key) are not passed in.
// What the permission model does not cover in this version of Node is the network, so that is
// closed here, before the plugin's code is loaded: without the network permission the modules
// that open connections cannot be imported and fetch is gone.
import { registerHooks } from 'node:module'
import { closeFetch, runPlugin, type PluginData } from './runtime-core.js'

/** Never importable by a plugin: each of these is a way around the limits above. */
const ALWAYS_CLOSED = ['module', 'child_process', 'worker_threads', 'cluster', 'inspector', 'inspector/promises', 'repl', 'vm', 'wasi', 'v8', 'trace_events', 'diagnostics_channel']
/** Importable only with the network permission. */
const NETWORK = ['net', 'tls', 'http', 'https', 'http2', 'dgram', 'dns', 'dns/promises']

function lockDown(permissions: string[]) {
  const closed = new Set(permissions.includes('network') ? ALWAYS_CLOSED : [...ALWAYS_CLOSED, ...NETWORK])
  const refuse = (specifier: string) => {
    const name = specifier.replace(/^node:/, '')
    if (!closed.has(name)) return
    throw new Error(NETWORK.includes(name) ? 'This plugin does not have the network permission' : `Plugins cannot use node:${name}`)
  }
  // import, require and import() all go through this.
  registerHooks({
    resolve(specifier, context, next) {
      refuse(specifier)
      return next(specifier, context)
    }
  })
  const proc = process as unknown as Record<string, unknown>
  const builtin = process.getBuiltinModule.bind(process)
  proc.getBuiltinModule = (id: string) => {
    refuse(String(id))
    return builtin(id)
  }
  // Doors into Node's internals, and ways to signal the server's own process.
  for (const name of ['binding', '_linkedBinding', 'dlopen', 'kill', '_kill', '_debugProcess', '_debugEnd', '_startProfilerIdleNotifier', 'setuid', 'setgid', 'seteuid', 'setegid', 'setgroups', 'initgroups', 'chdir']) {
    if (name in proc) {
      proc[name] = () => {
        throw new Error(`Plugins cannot use process.${name}`)
      }
    }
  }
  for (const name of ['ppid', 'report', 'mainModule', 'execPath', 'execArgv', 'argv', 'argv0']) {
    try {
      Object.defineProperty(process, name, { value: undefined, configurable: false, writable: false })
    } catch {
      // Not there, or fixed already.
    }
  }
  if (!permissions.includes('network')) {
    closeFetch()
    for (const name of ['WebSocket', 'EventSource', 'XMLHttpRequest']) delete (globalThis as Record<string, unknown>)[name]
  }
}

const send = process.send!.bind(process)
const handlers: ((message: never) => void)[] = []
let started = false
process.on('message', (message: { kind?: string; data?: PluginData }) => {
  if (!started) {
    // The first message carries what a worker thread would get as workerData.
    if (message?.kind !== 'start' || !message.data) return
    started = true
    lockDown(message.data.permissions)
    void runPlugin({ post: (m) => void send(m), onMessage: (h) => void handlers.push(h as never) }, message.data)
    return
  }
  for (const h of handlers) h(message as never)
})
// If the server goes away, so does the plugin.
process.on('disconnect', () => process.exit(0))
