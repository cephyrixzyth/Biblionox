import path from 'node:path'
import { decrypt, encrypt, MASK } from '../acquisition/secrets.js'
import { Setting } from '../model/index.js'
import { ACTION_IDS, ACTIONS, extOf, type ActionId } from './actions.js'
import { FileDropClient, ForgeClient, NoctifluxClient, type FetchLike } from './client.js'

export const NOCTIFLUX_SETTING = 'noctiflux.settings'

/** How a file reaches Noctiflux: by path, when both servers see the same folders, or by upload. */
export type Transport = 'shared' | 'upload'

export interface PathMapping {
  /** The folder as Biblionox sees it. */
  from: string
  /** The same folder as Noctiflux sees it. */
  to: string
}

/** Who does an action: Biblionox itself, or a Noctiflux flow. */
export type Worker = 'own' | 'noctiflux'

export interface ActionSetting {
  /** The admin's choice of who does it. Without one, Noctiflux does it where a flow is set, else Biblionox. */
  by?: Worker | null
  /** The Noctiflux flow that does this action (shared folders). */
  flowUid?: string | null
  flowName?: string | null
  /** The flow's number in the FileDrop portal (upload). */
  dropFlow?: number | null
}

export interface InboxRules {
  /** Unpack zip, 7z and RAR files that land in the inbox. */
  unpack: boolean
  /** Turn CBR and CB7 in the inbox into CBZ before they are added. */
  comics: boolean
  /** Turn MOBI ebooks in the inbox into EPUB before they are added. */
  ebooks: boolean
}

export interface NoctifluxSettings {
  enabled: boolean
  url: string
  token: string
  transport: Transport
  /** FileDrop portal address, for uploads. */
  dropUrl: string
  /**
   * A folder Biblionox copies each file into before sending it, so Noctiflux never works on the
   * library itself. It must be visible to Noctiflux through a path mapping when folders are shared.
   */
  stagingDir: string
  mappings: PathMapping[]
  actions: Partial<Record<ActionId, ActionSetting>>
  /** Pages taller than this are scaled down by "Shrink comic pages". */
  comicMaxHeight: number
  comicQuality: number
  inbox: InboxRules
  forgeUrl: string
  forgeKey: string
  /** Whisper's translate target for transcripts ("" keeps the spoken language). */
  transcriptLanguage: string
  /** Loudness target for audiobooks, in LUFS. */
  loudnessTarget: number
  /** Keep replaced files in the book's .biblionox-originals folder. Always true unless turned off. */
  keepOriginals: boolean
  /** Seconds between status checks. */
  pollSec: number
}

/**
 * Where Biblionox keeps its own files: DATA_DIR, else the folder the database file is in (in
 * Docker, /data), else "data" under the working folder. The working folder alone won't do: in
 * the container it is the read-only app folder.
 */
export const dataDir = () => {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR)
  const storage = process.env.DB_STORAGE
  return storage && storage !== ':memory:' ? path.dirname(path.resolve(storage)) : path.resolve('data')
}

export const defaults = (): NoctifluxSettings => ({
  enabled: false,
  url: process.env.NOCTIFLUX_URL ?? '',
  token: process.env.NOCTIFLUX_API_TOKEN ?? '',
  transport: 'shared',
  dropUrl: '',
  stagingDir: process.env.NOCTIFLUX_STAGING_DIR || path.join(dataDir(), 'noctiflux'),
  mappings: [],
  actions: {},
  comicMaxHeight: 2400,
  comicQuality: 80,
  inbox: { unpack: false, comics: false, ebooks: false },
  forgeUrl: process.env.NOCTIFLUX_FORGE_URL ?? '',
  forgeKey: process.env.NOCTIFLUX_FORGE_KEY ?? '',
  transcriptLanguage: '',
  loudnessTarget: -18,
  keepOriginals: true,
  pollSec: 10
})

export async function loadSettings(): Promise<NoctifluxSettings> {
  const row = await Setting.findByPk(NOCTIFLUX_SETTING)
  const base = defaults()
  if (!row) return base
  const stored = JSON.parse(String(row.get('value') || '{}')) as Partial<NoctifluxSettings>
  const s: NoctifluxSettings = { ...base, ...stored, inbox: { ...base.inbox, ...(stored.inbox ?? {}) }, actions: { ...(stored.actions ?? {}) } }
  if (stored.token) s.token = await decrypt(stored.token)
  if (stored.forgeKey) s.forgeKey = await decrypt(stored.forgeKey)
  return s
}

/** Settings for the browser: secrets masked. */
export function publicSettings(s: NoctifluxSettings) {
  return { ...s, token: s.token ? MASK : '', forgeKey: s.forgeKey ? MASK : '' }
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined)
const num = (v: unknown, min: number, max: number) => {
  const n = Number(v)
  if (v === undefined || v === null || v === '' || !Number.isFinite(n)) return undefined
  if (n < min || n > max) throw new Error(`Expected a number from ${min} to ${max}`)
  return n
}

function cleanUrl(v: string | undefined, label: string) {
  if (v === undefined || v === '') return v
  let u: URL
  try {
    u = new URL(v)
  } catch {
    throw new Error(`${label} must be a web address such as http://noctiflux:8787`)
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error(`${label} must start with http:// or https://`)
  return u.toString().replace(/\/$/, '')
}

/** Checks what the admin page sends and merges it over the stored settings. Secrets sent as the mask are kept. */
export async function saveSettings(input: Record<string, unknown>): Promise<NoctifluxSettings> {
  const current = await loadSettings()
  const next: NoctifluxSettings = { ...current, inbox: { ...current.inbox }, actions: { ...current.actions } }
  if (input.enabled !== undefined) next.enabled = input.enabled === true
  const url = cleanUrl(str(input.url), 'The Noctiflux address')
  if (url !== undefined) next.url = url
  const dropUrl = cleanUrl(str(input.dropUrl), 'The FileDrop address')
  if (dropUrl !== undefined) next.dropUrl = dropUrl
  const forgeUrl = cleanUrl(str(input.forgeUrl), 'The Forge address')
  if (forgeUrl !== undefined) next.forgeUrl = forgeUrl
  for (const key of ['token', 'forgeKey'] as const) {
    const v = str(input[key], 500)
    if (v !== undefined && v !== MASK) next[key] = v
  }
  if (input.transport !== undefined) {
    if (input.transport !== 'shared' && input.transport !== 'upload') throw new Error('Choose shared folders or upload')
    next.transport = input.transport
  }
  const staging = str(input.stagingDir)
  if (staging !== undefined) {
    if (!path.isAbsolute(staging)) throw new Error('The staging folder must be a full path')
    next.stagingDir = staging
  }
  if (input.mappings !== undefined) {
    if (!Array.isArray(input.mappings) || input.mappings.length > 20) throw new Error('Expected a list of up to 20 path mappings')
    next.mappings = input.mappings
      .map((m) => ({ from: str((m as PathMapping)?.from) ?? '', to: str((m as PathMapping)?.to) ?? '' }))
      .filter((m) => m.from && m.to)
  }
  if (input.actions !== undefined) {
    if (!input.actions || typeof input.actions !== 'object') throw new Error('Expected the flow for each action')
    for (const [id, a] of Object.entries(input.actions as Record<string, ActionSetting>)) {
      if (!ACTION_IDS.includes(id as ActionId)) continue
      const flowUid = str(a?.flowUid, 36)
      if (flowUid && !/^[0-9a-f-]{36}$/i.test(flowUid)) throw new Error('A flow id must be a Noctiflux flow uid')
      next.actions[id as ActionId] = { by: a?.by === 'own' || a?.by === 'noctiflux' ? a.by : null, flowUid: flowUid || null, flowName: str(a?.flowName, 255) || null, dropFlow: num(a?.dropFlow, 1, 2 ** 31 - 1) ?? null }
    }
  }
  const height = num(input.comicMaxHeight, 0, 20000)
  if (height !== undefined) next.comicMaxHeight = Math.round(height)
  const quality = num(input.comicQuality, 1, 100)
  if (quality !== undefined) next.comicQuality = Math.round(quality)
  const loud = num(input.loudnessTarget, -40, -5)
  if (loud !== undefined) next.loudnessTarget = loud
  const poll = num(input.pollSec, 2, 600)
  if (poll !== undefined) next.pollSec = Math.round(poll)
  const lang = str(input.transcriptLanguage, 10)
  if (lang !== undefined) {
    if (lang && !/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(lang)) throw new Error('Use a language code such as en or fr')
    next.transcriptLanguage = lang
  }
  if (input.keepOriginals !== undefined) next.keepOriginals = input.keepOriginals !== false
  if (input.inbox && typeof input.inbox === 'object') {
    const i = input.inbox as Partial<InboxRules>
    for (const k of ['unpack', 'comics', 'ebooks'] as const) if (i[k] !== undefined) next.inbox[k] = i[k] === true
  }
  await storeSettings(next)
  return next
}

export async function storeSettings(s: NoctifluxSettings) {
  const stored = { ...s, token: s.token ? await encrypt(s.token) : '', forgeKey: s.forgeKey ? await encrypt(s.forgeKey) : '' }
  await Setting.upsert({ key: NOCTIFLUX_SETTING, value: JSON.stringify(stored) })
}

/**
 * Who does an action for a file, or null when nobody here can. The other one steps in where the
 * first can't: a PDF needs Noctiflux even when Biblionox does the rest, and Biblionox does the
 * work while Noctiflux is turned off.
 */
export function workerFor(s: NoctifluxSettings, id: ActionId, file: string): Worker | null {
  const action = ACTIONS[id]
  const ext = extOf(file)
  const own = action.own.includes(ext)
  const a = s.actions[id]
  const flow = action.kind === 'forge' ? !!s.forgeUrl : !!(s.transport === 'shared' ? a?.flowUid : a?.dropFlow && !action.inboxOnly)
  const theirs = s.enabled && flow && (!action.inputs.length || action.inputs.includes(ext))
  if (own && (a?.by === 'own' || !theirs)) return 'own'
  return theirs ? 'noctiflux' : null
}

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')

/**
 * The path Noctiflux uses for a Biblionox path. The longest matching mapping wins; with none, the
 * path is the same on both sides (the two servers run on one machine or share mounts by name).
 */
export function toNoctifluxPath(local: string, mappings: PathMapping[]): string {
  const p = norm(local)
  const hit = [...mappings].sort((a, b) => norm(b.from).length - norm(a.from).length).find((m) => p === norm(m.from) || p.startsWith(norm(m.from) + '/'))
  if (!hit) return local
  const rest = p.slice(norm(hit.from).length)
  const to = hit.to.replace(/[\\/]+$/, '')
  // A Windows target (a drive letter or a network share) keeps backslashes.
  return /^[a-z]:\\|^\\\\/i.test(hit.to) ? to + rest.replace(/\//g, '\\') : to + rest
}

/** The reverse: a path Noctiflux reports, as Biblionox sees it, or null when no mapping covers it. */
export function fromNoctifluxPath(remote: string, mappings: PathMapping[]): string | null {
  const p = norm(remote)
  const hit = [...mappings].sort((a, b) => norm(b.to).length - norm(a.to).length).find((m) => p.toLowerCase() === norm(m.to).toLowerCase() || p.toLowerCase().startsWith(norm(m.to).toLowerCase() + '/'))
  if (!hit) return mappings.length ? null : remote
  return norm(hit.from) + p.slice(norm(hit.to).length)
}

export function desk(s: NoctifluxSettings, fetchImpl?: FetchLike) {
  if (!s.url || !s.token) throw new Error('Set the Noctiflux address and API token first')
  return new NoctifluxClient(s.url, s.token, fetchImpl)
}

export function drop(s: NoctifluxSettings, fetchImpl?: FetchLike) {
  if (!s.dropUrl) throw new Error('Set the FileDrop address to upload files to Noctiflux')
  return new FileDropClient(s.dropUrl, fetchImpl)
}

export function forge(s: NoctifluxSettings, fetchImpl?: FetchLike) {
  if (!s.forgeUrl || !s.forgeKey) throw new Error('Set the Forge address and worker key first')
  return new ForgeClient(s.forgeUrl, s.forgeKey, fetchImpl)
}
