import { createSign } from 'node:crypto'
import { APP_NAME } from '../meta.js'
import { guardedFetch } from '../net/guard.js'
import { download } from './transfer.js'
import { bad, DEEPEST, goodName, MOST_FILES, type RemoteFile, type RemoteSource } from './types.js'

/**
 * Google Drive, Dropbox and OneDrive, each through its own interface and only ever to read. None
 * lets a program in without being registered there first, and a server at home has no address of its
 * own to register for everyone, so its owner does that once:
 *
 * - Google Drive: a service account, which is an account for programs. The folder is shared with it.
 * - Dropbox: an app of the owner's. Dropbox shows a code after the sign-in, which is pasted here.
 * - OneDrive: an app of the owner's. A short code from Microsoft is typed in on its sign-in page.
 */
export const CLOUDS = ['gdrive', 'dropbox', 'onedrive'] as const
export type Cloud = (typeof CLOUDS)[number]
export const isCloud = (kind: unknown): kind is Cloud => CLOUDS.includes(kind as Cloud)
const NAMES: Record<Cloud, string> = { gdrive: 'Google Drive', dropbox: 'Dropbox', onedrive: 'OneDrive' }

const MICROSOFT = 'https://login.microsoftonline.com/common/oauth2/v2.0'
const GRAPH = 'https://graph.microsoft.com/v1.0/me/drive'

let network: typeof fetch | undefined
/** Stands in for the clouds in tests. */
export const setCloudFetch = (f: typeof fetch | undefined) => void (network = f)

type Json = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** Asks once more after a while when the cloud says it is being asked too much. */
async function send(url: string, init: RequestInit, headers: Record<string, string> = {}): Promise<Response> {
  const { origin } = new URL(url)
  for (let turn = 0; ; turn++) {
    // Files are often handed out from another address, which gets no sign-in.
    const res = await guardedFetch(url, init, { fetch: network, allowPrivate: !!network, headersFor: (u) => ({ 'User-Agent': APP_NAME, ...(new URL(u).origin === origin ? headers : {}) }) as Record<string, string> })
    if (![429, 503].includes(res.status) || turn >= 3) return res
    await res.body?.cancel().catch(() => undefined)
    const wait = Math.min(60, Math.max(1, Number(res.headers.get('retry-after')) || 2 ** turn * 2))
    await new Promise<void>((done, stop) => {
      const timer = setTimeout(done, wait * 1000)
      init.signal?.addEventListener('abort', () => (clearTimeout(timer), stop(init.signal!.reason as Error)), { once: true })
    })
  }
}

async function ask(cloud: Cloud, url: string, init: RequestInit, headers: Record<string, string> = {}): Promise<{ status: number; body: Json }> {
  let res: Response
  try {
    res = await send(url, { ...init, signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(init.signal ? [init.signal] : [])]) }, headers)
  } catch (err) {
    if (init.signal?.aborted) throw err
    throw bad(`Could not reach ${NAMES[cloud]}: ${(err as Error).message}`)
  }
  const body = (await res.json().catch(() => ({}))) as Json
  return { status: res.status, body: typeof body === 'object' && body ? body : {} }
}

const form = (fields: Record<string, string>): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })

// ---- Signing in ----

export interface ServiceKey {
  client_email: string
  private_key: string
}

/** The key file of a Google service account. */
export function readServiceKey(text: string): ServiceKey {
  try {
    const k = JSON.parse(text) as Partial<ServiceKey> & { type?: string }
    if (k.type === 'service_account' && k.client_email && k.private_key?.includes('PRIVATE KEY')) return { client_email: k.client_email, private_key: k.private_key }
  } catch {
    // Said below.
  }
  throw bad('Paste the whole key file of the Google service account')
}

/** Where to sign in, and for OneDrive the code to type there. */
export async function startCloudSignIn(cloud: Cloud, appId: string): Promise<{ url: string; userCode?: string; code?: string }> {
  if (!appId) throw bad('Give the id of your app first')
  if (cloud === 'dropbox') return { url: `https://www.dropbox.com/oauth2/authorize?${new URLSearchParams({ client_id: appId, response_type: 'code', token_access_type: 'offline' }).toString()}` }
  if (cloud !== 'onedrive') throw bad('Google Drive needs no sign-in here')
  const { status, body } = await ask(cloud, `${MICROSOFT}/devicecode`, form({ client_id: appId, scope: 'Files.Read offline_access' }))
  if (status !== 200 || !str(body.device_code)) throw bad(`OneDrive refused the sign-in: ${reason(body, status)}`)
  return { url: str(body.verification_uri), userCode: str(body.user_code), code: str(body.device_code) }
}

const reason = (body: Json, status: number) => (str(body.error_description) || str((body.error as Json | undefined)?.message) || str(body.error_summary) || str(body.error) || String(status)).split(/[\r\n]/)[0].slice(0, 300)

/** Trades the code for a sign-in that lasts. */
export async function finishCloudSignIn(cloud: Cloud, app: { id: string; secret: string }, code: string): Promise<string> {
  const { status, body } =
    cloud === 'dropbox'
      ? await ask(cloud, 'https://api.dropboxapi.com/oauth2/token', form({ grant_type: 'authorization_code', code: code.trim(), client_id: app.id, client_secret: app.secret }))
      : await ask(cloud, `${MICROSOFT}/token`, form({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code, client_id: app.id }))
  if (body.error === 'authorization_pending') throw bad('Finish signing in on the page that opened first')
  if (status !== 200 || !str(body.refresh_token)) throw bad(`${NAMES[cloud]} refused the sign-in: ${reason(body, status)}`)
  return str(body.refresh_token)
}

export interface CloudLogin {
  appId: string
  secret: string
  /** Google's key file, or the lasting sign-in of the other two. */
  key: string
  /** Microsoft gives a new lasting sign-in each time, and the old one runs out. */
  renewed?: (key: string) => Promise<void>
}

/** Gives a pass that works right now, and gets a new one shortly before it runs out. */
function passes(cloud: Cloud, login: CloudLogin): () => Promise<Record<string, string>> {
  let pass = ''
  let until = 0
  let key = login.key
  const get = async () => {
    if (cloud === 'gdrive') {
      const k = readServiceKey(key)
      const now = Math.floor(Date.now() / 1000)
      const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
      const claim = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`
      let signed: string
      try {
        signed = createSign('RSA-SHA256').update(claim).sign(k.private_key, 'base64url')
      } catch {
        throw bad('Paste the whole key file of the Google service account')
      }
      return ask(cloud, 'https://oauth2.googleapis.com/token', form({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${signed}` }))
    }
    const fields = { grant_type: 'refresh_token', refresh_token: key, client_id: login.appId }
    return cloud === 'dropbox' ? ask(cloud, 'https://api.dropboxapi.com/oauth2/token', form({ ...fields, client_secret: login.secret })) : ask(cloud, `${MICROSOFT}/token`, form({ ...fields, scope: 'Files.Read offline_access' }))
  }
  return async () => {
    if (Date.now() > until) {
      const { status, body } = await get()
      if (status !== 200 || !str(body.access_token)) throw bad(status >= 500 ? `Could not reach ${NAMES[cloud]}: ${status}` : `${NAMES[cloud]} refused the sign-in: ${reason(body, status)}`)
      pass = str(body.access_token)
      until = Date.now() + ((Number(body.expires_in) || 3600) - 300) * 1000
      const next = str(body.refresh_token)
      if (next && next !== key) {
        key = next
        await login.renewed?.(next)
      }
    }
    return { Authorization: `Bearer ${pass}` }
  }
}

// ---- Addresses ----

/** The folder as it is kept and shown: Google's by its link, the others by their path. */
export function cloudAddress(cloud: Cloud, input: unknown): string {
  const typed = str(input).trim()
  if (cloud === 'gdrive') {
    const id = /\/folders\/([\w-]{10,})/.exec(typed)?.[1] ?? /[?&]id=([\w-]{10,})/.exec(typed)?.[1] ?? /^[\w-]{10,}$/.exec(typed)?.[0]
    if (!id) throw bad('Give the link of the Google Drive folder')
    return `https://drive.google.com/drive/folders/${id}`
  }
  const path = typed.replace(new RegExp(`^${cloud}:`, 'i'), '')
  if (/^[a-z]+:\/\//i.test(path)) throw bad('Give the folder by its place, such as /Books')
  const parts = path.split(/[\\/]+/).filter(Boolean)
  if (parts.some((p) => p === '..' || p === '.')) throw bad('Give the folder by its place, such as /Books')
  return `${cloud}:/${parts.join('/')}`
}

const partsOf = (address: string) => address.slice(address.indexOf(':/') + 2).split('/').filter(Boolean)

// ---- Reading ----

interface Found extends RemoteFile {
  id: string
}
interface Child {
  id: string
  name: string
  folder: boolean
  size: number
  stamp: string
  modified: string
}

const tooMany = () => bad('There are too many files on the other computer. Choose a smaller folder.')
const refused = (cloud: Cloud, status: number, body: Json) => {
  if (status === 404 || /not_found/.test(str(body.error_summary))) return bad(cloud === 'gdrive' ? 'There is no such folder, or it is not shared with the service account' : 'There is no such folder on the other computer')
  return bad(`${NAMES[cloud]} answered with an error: ${reason(body, status)}`)
}

const fileOf = (path: string, c: Child): Found => {
  const time = Date.parse(c.modified)
  return { path, id: c.id, size: c.size, stamp: c.stamp || c.modified, mtime: Number.isNaN(time) ? null : new Date(time) }
}

/** Goes through folders one by one. */
async function walk(top: string, childrenOf: (id: string) => Promise<Child[]>): Promise<Map<string, Found>> {
  const files = new Map<string, Found>()
  const seen = new Set([top])
  const folders = [{ id: top, path: '', depth: 0 }]
  for (let next = folders.shift(); next; next = folders.shift()) {
    for (const c of await childrenOf(next.id)) {
      // Google lets a name have a slash in it.
      const name = c.name.replace(/[\\/]/g, '-')
      if (!goodName(name)) continue
      const path = next.path ? `${next.path}/${name}` : name
      if (c.folder) {
        if (next.depth < DEEPEST && !seen.has(c.id)) folders.push({ id: c.id, path, depth: next.depth + 1 })
        seen.add(c.id)
        continue
      }
      // Google also lets two files have one name. The same one of them is taken every time.
      const other = files.get(path)
      if (other && other.id < c.id) continue
      files.set(path, fileOf(path, c))
      if (files.size > MOST_FILES) throw tooMany()
    }
  }
  return files
}

export function openCloud(cloud: Cloud, address: string, login: CloudLogin): RemoteSource {
  const pass = passes(cloud, login)
  let found = new Map<string, Found>()

  const get = async (url: string, signal?: AbortSignal, init: RequestInit = {}) => {
    const { status, body } = await ask(cloud, url, { ...init, signal }, await pass())
    if (status !== 200) throw refused(cloud, status, body)
    return body
  }

  const google = (signal?: AbortSignal) => {
    const all = { supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' }
    return async (id: string) => {
      const out: Child[] = []
      for (let page = ''; ; ) {
        const query = new URLSearchParams({ q: `'${id}' in parents and trashed = false`, pageSize: '1000', fields: 'nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime)', ...all, ...(page ? { pageToken: page } : {}) })
        const body = await get(`https://www.googleapis.com/drive/v3/files?${query.toString()}`, signal)
        for (const f of (body.files as Json[] | undefined) ?? []) {
          const folder = f.mimeType === 'application/vnd.google-apps.folder'
          // Google's own documents aren't files.
          if (!folder && str(f.mimeType).startsWith('application/vnd.google-apps')) continue
          out.push({ id: str(f.id), name: str(f.name), folder, size: Number(f.size) || 0, stamp: str(f.md5Checksum), modified: str(f.modifiedTime) })
        }
        page = str(body.nextPageToken)
        if (!page) return out
      }
    }
  }

  const microsoft = (signal?: AbortSignal) => async (id: string) => {
    const out: Child[] = []
    let url = `${GRAPH}/items/${encodeURIComponent(id)}/children?$top=200&$select=id,name,size,file,folder,cTag,lastModifiedDateTime`
    while (url) {
      if (!url.startsWith('https://graph.microsoft.com/')) throw bad('OneDrive answered with an error: nextLink')
      const body = await get(url, signal)
      for (const f of (body.value as Json[] | undefined) ?? []) {
        // Neither a file nor a folder: a notebook, say.
        if (f.folder || f.file) out.push({ id: str(f.id), name: str(f.name), folder: !!f.folder, size: Number(f.size) || 0, stamp: str(f.cTag), modified: str(f.lastModifiedDateTime) })
      }
      url = str(body['@odata.nextLink'])
    }
    return out
  }

  const dropbox = async (signal?: AbortSignal) => {
    const own = partsOf(address)
    const files = new Map<string, Found>()
    const post = (what: string, body: object) => get(`https://api.dropboxapi.com/2/files/${what}`, signal, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    let page = await post('list_folder', { path: own.length ? `/${own.join('/')}` : '', recursive: true, limit: 2000 })
    for (;;) {
      for (const f of (page.entries as Json[] | undefined) ?? []) {
        const parts = str(f.path_display).split('/').filter(Boolean).slice(own.length)
        if (f['.tag'] !== 'file' || f.is_downloadable === false || !parts.length || parts.length > DEEPEST + 1 || !parts.every(goodName)) continue
        const path = parts.join('/')
        files.set(path, fileOf(path, { id: str(f.id), name: '', folder: false, size: Number(f.size) || 0, stamp: str(f.content_hash), modified: str(f.server_modified) }))
        if (files.size > MOST_FILES) throw tooMany()
      }
      if (!page.has_more) return files
      page = await post('list_folder/continue', { cursor: page.cursor })
    }
  }

  return {
    async list(signal) {
      if (cloud === 'dropbox') found = await dropbox(signal)
      else if (cloud === 'gdrive') {
        const id = address.split('/').pop()!
        // A folder that isn't shared lists as empty, so it is asked for by itself first.
        const top = await get(`https://www.googleapis.com/drive/v3/files/${id}?fields=mimeType&supportsAllDrives=true`, signal)
        if (top.mimeType !== 'application/vnd.google-apps.folder') throw bad('Give the link of the Google Drive folder')
        found = await walk(id, google(signal))
      } else {
        const own = partsOf(address)
        const top = await get(own.length ? `${GRAPH}/root:/${own.map(encodeURIComponent).join('/')}` : `${GRAPH}/root`, signal)
        if (!top.folder) throw bad('There is no such folder on the other computer')
        found = await walk(str(top.id), microsoft(signal))
      }
      return [...found.values()].map(({ path, size, stamp, mtime }) => ({ path, size, stamp, mtime }))
    },
    async fetch(file, to, signal) {
      const id = found.get(file.path)?.id
      if (!id) throw new Error('A folder went away while it was being read')
      const headers = await pass()
      await download(
        (stop) =>
          cloud === 'gdrive'
            ? send(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { signal: stop }, headers)
            : cloud === 'onedrive'
              ? send(`${GRAPH}/items/${encodeURIComponent(id)}/content`, { signal: stop }, headers)
              : send('https://content.dropboxapi.com/2/files/download', { method: 'POST', signal: stop }, { ...headers, 'Dropbox-API-Arg': JSON.stringify({ path: id }) }),
        to,
        signal
      )
    },
    close() {}
  }
}
