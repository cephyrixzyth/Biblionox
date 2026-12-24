import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as nodeModule from 'node:module'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { EXTENSION_METHODS, validateManifest, type ExtensionPoint, type Permission, type PluginManifest } from '@biblionox/sdk'
import { PluginRecord, PluginScope } from '../model/index.js'
import { compiled } from './compiled.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const RUNTIME = compiled(here, 'worker-runtime')
const PROCESS_RUNTIME = compiled(here, 'process-runtime')

const MAX_MANIFEST_BYTES = 1024 * 1024
const MAX_PLUGIN_BYTES = 20 * 1024 * 1024

/**
 * Fetches part of a plugin an admin is installing. The address is the admin's own choice and may
 * be on the home network, so it is not held to public addresses; it is held to a time and a size,
 * so a server that never answers or never stops can't tie up the request or fill the memory.
 */
async function download(url: string | URL, what: string, maxBytes: number): Promise<Buffer> {
  if (!/^https?:$/.test(new URL(url).protocol)) throw new Error('The address must start with http:// or https://')
  let res: Response
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  } catch (err) {
    throw new Error(`Could not fetch ${what}: ${(err as Error).name === 'TimeoutError' ? 'no answer in 30 seconds' : (err as Error).message}`, { cause: err })
  }
  if (!res.ok) throw new Error(`Could not fetch ${what} (${res.status})`)
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length
    if (size > maxBytes) throw new Error(`The ${what} is larger than ${Math.round(maxBytes / (1024 * 1024))} MB`)
    parts.push(part)
  }
  return Buffer.concat(parts)
}

/** What the host needs from wherever a plugin runs: a worker thread or a process of its own. */
interface Runner {
  postMessage(message: unknown): void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: 'message' | 'error' | 'exit', handler: (arg: any) => void): void
  terminate(): Promise<unknown>
}

interface Loaded {
  worker: Runner
  points: ExtensionPoint[]
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>
}

export interface BuiltinPlugin {
  manifest: PluginManifest
  entry: string
}

export interface HostOptions {
  /** The local plugins folder (gitignored in the repo). */
  folder: string
  builtins?: BuiltinPlugin[]
  /** Per-call timeout in milliseconds. */
  timeoutMs?: number
  /**
   * Whether plugins that did not ship with the server run in a locked-down process of their own
   * (the default). Off, they run in a worker thread like the built-in ones, with nothing but
   * fetch closed to them.
   */
  isolate?: boolean
  log?: (pluginId: string, level: string, message: string) => void
}

/**
 * Loads plugins into worker threads and calls them through their extension points. A plugin that
 * crashes, hangs or throws takes only its own worker down.
 */
export class PluginHost {
  private loaded = new Map<string, Loaded>()
  private entries = new Map<string, string>()
  private nextCall = 1

  constructor(private readonly options: HostOptions) {}

  /** Registers built-in plugins and every folder in the plugins folder that has a valid manifest. */
  async discover(): Promise<{ id: string; problems: string[] }[]> {
    const results: { id: string; problems: string[] }[] = []
    for (const b of this.options.builtins ?? []) {
      this.entries.set(b.manifest.id, b.entry)
      await this.record(b.manifest, 'builtin', null, true)
      results.push({ id: b.manifest.id, problems: [] })
    }
    if (!existsSync(this.options.folder)) return results
    for (const name of readdirSync(this.options.folder, { withFileTypes: true })) {
      if (!name.isDirectory()) continue
      const dir = path.join(this.options.folder, name.name)
      const manifestPath = path.join(dir, 'manifest.json')
      if (!existsSync(manifestPath)) continue
      let manifest: PluginManifest
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      } catch {
        results.push({ id: name.name, problems: ['manifest.json is not valid JSON'] })
        continue
      }
      const problems = validateManifest(manifest)
      const entry = path.resolve(dir, manifest.main ?? 'index.js')
      if (!entry.startsWith(path.resolve(dir) + path.sep)) problems.push('main must stay inside the plugin folder')
      else if (!existsSync(entry)) problems.push(`entry ${manifest.main ?? 'index.js'} not found`)
      results.push({ id: manifest.id ?? name.name, problems })
      if (problems.length) continue
      this.entries.set(manifest.id, entry)
      const existing = await PluginRecord.findByPk(manifest.id)
      await this.record(manifest, (existing?.get('origin') as 'url' | undefined) ?? 'folder', (existing?.get('sourceUrl') as string) ?? null, false)
    }
    return results
  }

  /**
   * Downloads a plugin from the URL of its manifest.json, checks the entry's sha256 when the
   * manifest or caller gives one, and saves it into the plugins folder. It starts disabled.
   */
  async installFromUrl(manifestUrl: string, expectedSha256?: string) {
    let manifest: PluginManifest
    try {
      manifest = JSON.parse((await download(manifestUrl, 'manifest', MAX_MANIFEST_BYTES)).toString('utf8')) as PluginManifest
    } catch (err) {
      throw err instanceof SyntaxError ? new Error('The manifest is not valid JSON') : err
    }
    const problems = validateManifest(manifest)
    if (problems.length) throw new Error(`Invalid manifest: ${problems.join('; ')}`)
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(manifest.id)) throw new Error('Invalid plugin id')
    const main = manifest.main ?? 'index.js'
    if (main.includes('..') || path.isAbsolute(main)) throw new Error('main must be a relative path inside the plugin')
    const code = await download(new URL(main, manifestUrl), 'plugin code', MAX_PLUGIN_BYTES)
    const digest = createHash('sha256').update(code).digest('hex')
    const wanted = expectedSha256 ?? manifest.sha256
    if (wanted && wanted.toLowerCase() !== digest) throw new Error('Plugin code does not match its sha256')
    const dir = path.join(this.options.folder, manifest.id)
    mkdirSync(path.dirname(path.join(dir, main)), { recursive: true })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
    writeFileSync(path.join(dir, main), code)
    this.entries.set(manifest.id, path.join(dir, main))
    await this.unload(manifest.id)
    await this.record(manifest, 'url', manifestUrl, false)
    return { id: manifest.id, sha256: digest, permissions: manifest.permissions }
  }

  /** An admin approves permissions and turns the plugin on. It may not ask for more than it was granted. */
  async enable(id: string, granted: Permission[]) {
    const rec = await PluginRecord.findByPk(id)
    if (!rec) throw new Error('Unknown plugin')
    const wanted = (rec.get('manifest') as PluginManifest).permissions ?? []
    const missing = wanted.filter((p) => !granted.includes(p))
    if (missing.length) throw new Error(`Permissions not granted: ${missing.join(', ')}`)
    rec.set({ grantedPermissions: wanted, enabled: true })
    await rec.save()
  }

  async disable(id: string) {
    await PluginRecord.update({ enabled: false }, { where: { id } })
    await this.unload(id)
  }

  /** Saves a plugin's settings. */
  async setSettings(id: string, settings: Record<string, unknown> = {}) {
    const existing = await PluginScope.findOne({ where: { pluginId: id, scope: 'global' } })
    if (existing) {
      existing.set({ enabled: true, settings })
      await existing.save()
    } else await PluginScope.create({ pluginId: id, scope: 'global', enabled: true, settings })
    this.loaded.get(id)?.worker.postMessage({ kind: 'settings', settings: await this.settingsFor(id) })
  }

  async isEnabled(id: string) {
    return Boolean((await PluginRecord.findByPk(id))?.get('enabled'))
  }

  /** Enabled plugins that provide an extension point. */
  async providers(point: ExtensionPoint) {
    const recs = await PluginRecord.findAll({ where: { enabled: true }, order: [['id', 'ASC']] })
    return recs.filter((r) => (r.get('manifest') as PluginManifest).provides.includes(point)).map((r) => r.get('id') as string)
  }

  /** The manifest of an installed plugin, or null. */
  async manifestOf(id: string): Promise<PluginManifest | null> {
    const rec = await PluginRecord.findByPk(id)
    return rec ? (rec.get('manifest') as PluginManifest) : null
  }

  /**
   * Calls a plugin. `timeoutMs` is for the few calls that are slow by nature (a catalogue search
   * through the extension host, a round of price checks); everything else gets the host's limit.
   */
  async invoke<T = unknown>(id: string, point: ExtensionPoint, method: string, args: unknown[] = [], timeoutMs?: number): Promise<T> {
    if (!EXTENSION_METHODS[point]?.includes(method)) throw new Error(`${point} has no method ${method}`)
    if (!(await this.isEnabled(id))) throw new Error(`Plugin ${id} is not enabled`)
    const loaded = await this.load(id)
    if (!loaded.points.includes(point)) throw new Error(`Plugin ${id} did not register ${point}`)
    const callId = this.nextCall++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        loaded.pending.delete(callId)
        reject(new Error(`Plugin ${id} timed out`))
        // A hung plugin is restarted on the next call. Only this worker is stopped: by now a
        // fresh one may already be running under the same id.
        void this.stop(id, loaded)
      }, timeoutMs ?? this.options.timeoutMs ?? 30_000)
      loaded.pending.set(callId, { resolve: resolve as (v: unknown) => void, reject, timer })
      loaded.worker.postMessage({ kind: 'invoke', id: callId, point, method, args })
    })
  }

  async unload(id: string) {
    // One that is still starting is waited for, so it can't appear after it was unloaded.
    const l = this.loaded.get(id) ?? (await this.loading.get(id)?.catch(() => undefined))
    if (l) await this.stop(id, l)
  }

  private async stop(id: string, l: Loaded, why = 'stopped') {
    if (this.loaded.get(id) === l) this.loaded.delete(id)
    for (const p of l.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new Error(`Plugin ${id} ${why}`))
    }
    l.pending.clear()
    await l.worker.terminate()
  }

  async close() {
    for (const id of [...this.loaded.keys()]) await this.unload(id)
  }

  private async settingsFor(id: string) {
    const rec = await PluginRecord.findByPk(id)
    const schema = (rec?.get('manifest') as PluginManifest | undefined)?.settings
    const defaults = Object.fromEntries(Object.entries(schema?.properties ?? {}).map(([k, v]) => [k, v.default]))
    const saved = await PluginScope.findOne({ where: { pluginId: id, scope: 'global' } })
    return { ...defaults, ...((saved?.get('settings') as object) ?? {}) }
  }

  private loading = new Map<string, Promise<Loaded>>()

  /** The plugin's running worker. Calls that arrive while it starts share the one start. */
  private load(id: string): Promise<Loaded> {
    const existing = this.loaded.get(id)
    if (existing) return Promise.resolve(existing)
    let starting = this.loading.get(id)
    if (!starting) {
      starting = this.start(id).finally(() => this.loading.delete(id))
      this.loading.set(id, starting)
    }
    return starting
  }

  private async start(id: string): Promise<Loaded> {
    const rec = await PluginRecord.findByPk(id)
    const entry = this.entries.get(id)
    if (!rec || !entry) throw new Error(`Plugin ${id} is not installed`)
    const data = { entry, permissions: (rec.get('grantedPermissions') as string[]) ?? [], settings: await this.settingsFor(id) }
    const worker: Runner =
      rec.get('origin') !== 'builtin' && this.options.isolate !== false
        ? this.isolated(id, data)
        : this.threaded(data)
    const loaded: Loaded = { worker, points: [], pending: new Map() }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Plugin ${id} took too long to start`)), 10_000)
      worker.on('message', (msg: { kind: string; id?: number; ok?: boolean; result?: unknown; error?: string; points?: ExtensionPoint[]; level?: string; message?: string }) => {
        if (msg.kind === 'ready') {
          clearTimeout(timer)
          loaded.points = msg.points ?? []
          resolve()
        } else if (msg.kind === 'load-error') {
          clearTimeout(timer)
          reject(new Error(`Plugin ${id} failed to load: ${msg.error}`))
        } else if (msg.kind === 'log') {
          this.options.log?.(id, msg.level ?? 'info', msg.message ?? '')
        } else if (msg.kind === 'result' && msg.id) {
          const p = loaded.pending.get(msg.id)
          if (!p) return
          loaded.pending.delete(msg.id)
          clearTimeout(p.timer)
          if (msg.ok) p.resolve(msg.result)
          else p.reject(new Error(msg.error))
        }
      })
      worker.on('error', (err) => {
        clearTimeout(timer)
        reject(err)
        void this.stop(id, loaded, `crashed: ${err.message}`)
      })
      worker.on('exit', () => {
        // One that goes away while starting has failed to start.
        clearTimeout(timer)
        reject(new Error(`Plugin ${id} stopped while starting`))
        // Calls still waiting when the worker goes away are answered now, not at their timeout.
        void this.stop(id, loaded)
      })
    }).catch(async (err) => {
      await worker.terminate()
      throw err
    })
    this.loaded.set(id, loaded)
    return loaded
  }

  /** Starts a built-in plugin in a worker thread. */
  private threaded(data: { entry: string; permissions: string[]; settings: Record<string, unknown> }): Runner {
    const worker = new Worker(RUNTIME, {
      workerData: data,
      resourceLimits: { maxOldGenerationSizeMb: 256 },
      env: {} // Plugins don't see the server's environment, where database passwords live.
    })
    return { postMessage: (message) => worker.postMessage(message), on: (event, handler) => void worker.on(event, handler), terminate: () => worker.terminate() }
  }

  /**
   * Starts a plugin in its own process with Node's permission model on: it can read its own
   * folder and nothing else, write nothing, start no programs or threads, and sees none of the
   * server's environment. files:read and files:write, when the admin granted them, open reading
   * and writing of files. The network is closed inside the process (see process-runtime).
   */
  private isolated(id: string, data: { entry: string; permissions: string[]; settings: Record<string, unknown> }): Runner {
    if (typeof (nodeModule as { registerHooks?: unknown }).registerHooks !== 'function') {
      throw new Error(`Plugin ${id} needs Node 22.15 or newer to run safely; this server runs ${process.version}`)
    }
    // The plugin's own folder: the one under the plugins folder that holds its entry.
    const inFolder = path.relative(this.options.folder, data.entry)
    const folder = (inFolder.startsWith('..') || path.isAbsolute(inFolder) ? path.dirname(data.entry) : path.join(this.options.folder, inFolder.split(path.sep)[0])) + path.sep
    const execArgv = ['--permission', `--allow-fs-read=${path.dirname(PROCESS_RUNTIME)}${path.sep}`, `--allow-fs-read=${folder}`, '--max-old-space-size=256', '--no-warnings']
    if (data.permissions.includes('files:read')) execArgv.push('--allow-fs-read=*')
    if (data.permissions.includes('files:write')) execArgv.push('--allow-fs-write=*')
    const child = fork(PROCESS_RUNTIME, [], { env: {}, execArgv, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], cwd: folder })
    child.stderr?.on('data', (chunk: Buffer) => this.options.log?.(id, 'error', chunk.toString('utf8').trim().slice(0, 2000)))
    const gone = new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
      // One that never started has no exit to wait for.
      child.once('error', () => child.pid === undefined && resolve())
    })
    child.send({ kind: 'start', data }, () => undefined)
    return {
      postMessage: (message) => {
        if (child.connected) child.send(message as object, () => undefined)
      },
      on: (event, handler) => void child.on(event, handler),
      terminate: async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await gone
      }
    }
  }

  private async record(manifest: PluginManifest, origin: 'builtin' | 'folder' | 'url', sourceUrl: string | null, enable: boolean) {
    const existing = await PluginRecord.findByPk(manifest.id)
    if (existing) {
      const grantedBefore = (existing.get('grantedPermissions') as string[]) ?? []
      // A new version that asks for more than was approved is switched off until approved again.
      const needsApproval = (manifest.permissions ?? []).some((p) => !grantedBefore.includes(p))
      existing.set({
        version: manifest.version,
        manifest,
        origin,
        sourceUrl,
        enabled: needsApproval && origin !== 'builtin' ? false : existing.get('enabled')
      })
      await existing.save()
      return existing
    }
    return PluginRecord.create({
      id: manifest.id,
      version: manifest.version,
      origin,
      sourceUrl,
      manifest,
      grantedPermissions: enable ? (manifest.permissions ?? []) : [],
      enabled: enable
    })
  }
}
