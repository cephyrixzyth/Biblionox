// Runs one built-in plugin inside a worker thread. The host talks to it only through messages.
// A worker thread keeps a plugin's crashes, memory use and hangs away from the server, but it is
// not a security boundary, so only the plugins that ship with the server run this way. Plugins
// from the plugins folder or a URL run in a locked-down process of their own (process-runtime).
import { parentPort, workerData } from 'node:worker_threads'
import { closeFetch, runPlugin, type PluginData } from './runtime-core.js'

const port = parentPort!
const data = workerData as PluginData

if (!data.permissions.includes('network')) closeFetch()

await runPlugin({ post: (m) => port.postMessage(m), onMessage: (h) => void port.on('message', h) }, data)
