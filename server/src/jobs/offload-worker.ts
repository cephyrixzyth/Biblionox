// The helper thread behind offload(): loads the named module next to it and calls the named
// export. Only the server's own code posts here, with module names written in the source.
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parentPort } from 'node:worker_threads'

const here = path.dirname(fileURLToPath(import.meta.url))
const port = parentPort!

port.on('message', (msg: { id: number; module: string; fn: string; args: unknown[] }) => {
  void (async () => {
    try {
      const mod = (await import(pathToFileURL(path.join(here, '..', `${msg.module}.js`)).href)) as Record<string, (...a: unknown[]) => unknown>
      const result = await mod[msg.fn](...msg.args)
      port.postMessage({ id: msg.id, ok: true, result })
    } catch (err) {
      port.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  })()
})
