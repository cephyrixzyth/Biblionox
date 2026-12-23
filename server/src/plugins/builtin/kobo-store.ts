import { createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { DownloadOptions, DownloadPart, DownloadPlan, LibraryPage, Plugin, PluginManifest, SignInInput, SignInStep, Store, StoreContext, StoreCredentials, StoreItem } from '@biblionox/sdk'
import { STORE_ERRORS } from '@biblionox/sdk'

export const manifest: PluginManifest = {
  id: 'builtin.kobo-store',
  name: 'Kobo',
  version: '1.0.0',
  sdk: 1,
  description: 'Imports ebooks and audiobooks you bought on Kobo into your library as a personal backup. Links with a code, as a Kobo e-reader does; your password never reaches this server.',
  provides: ['store'],
  permissions: ['network', 'secrets']
}

const PLATFORM_ID = '00000000-0000-0000-0000-000000000373'
const APP_VERSION = '4.38.23171'
const USER_AGENT = `Mozilla/5.0 (Linux; U; Android 2.0; en-us;) AppleWebKit/538.1 (KHTML, like Gecko) Version/4.0 Mobile Safari/538.1 (Kobo Touch 0373/${APP_VERSION})`
const CLIENT_KEY = Buffer.from(PLATFORM_ID).toString('base64')

interface Creds {
  deviceId: string
  serial: string
  userId: string
  userKey: string
  accessToken: string
  refreshToken: string
}

const timeout = (ms = 25_000) => AbortSignal.timeout(ms)
const storeApi = (ctx: StoreContext) => ctx.endpoints?.api ?? 'https://storeapi.kobo.com'
const authSite = (ctx: StoreContext) => ctx.endpoints?.auth ?? 'https://auth.kobobooks.com'
const hex = (n: number) => randomBytes(n / 2).toString('hex')

async function json(res: Response, what: string) {
  const text = await res.text()
  if (!res.ok) {
    if (res.status === 401) throw new Error(`${STORE_ERRORS.signIn} Kobo refused the sign-in (${what})`)
    if (res.status === 429) throw new Error(`${STORE_ERRORS.throttled} Kobo is limiting requests (${what})`)
    throw new Error(`Kobo ${what} failed (${res.status}): ${text.slice(0, 200)}`)
  }
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error(`Kobo ${what} sent something that is not JSON`)
  }
}

/** Registers (or re-registers, with the user key) this server as a Kobo device. */
async function authDevice(ctx: StoreContext, deviceId: string, serialNumber: string, userKey?: string) {
  const res = await fetch(`${storeApi(ctx)}/v1/auth/device`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({
      AffiliateName: 'Kobo',
      AppVersion: APP_VERSION,
      ClientKey: CLIENT_KEY,
      DeviceId: deviceId,
      PlatformId: PLATFORM_ID,
      SerialNumber: serialNumber,
      ...(userKey ? { UserKey: userKey } : {})
    }),
    signal: timeout()
  })
  const body = await json(res, 'device sign-in')
  if (body.TokenType !== 'Bearer') throw new Error('Kobo answered the sign-in in a way this version does not understand')
  return { accessToken: String(body.AccessToken), refreshToken: String(body.RefreshToken), userKey: body.UserKey ? String(body.UserKey) : undefined }
}

/** Reads the activation page: the code to show and where to poll. */
export function parseActivationPage(html: string, base: string) {
  const poll = /data-poll-endpoint="([^"]+)"/.exec(html)?.[1]
  const code = /qrcodegenerator\/generate.+?%26code%3D(\d+)/.exec(html)?.[1] ?? /data-activation-code="(\d+)"/.exec(html)?.[1]
  if (!poll || !code) throw new Error('Kobo’s activation page has changed and the code could not be read. Try again later or report it.')
  const unescaped = poll.replace(/&amp;/g, '&')
  // The endpoint is a path on the activation site.
  return { pollUrl: /^https?:/.test(unescaped) ? unescaped : `${base.replace(/\/$/, '')}${unescaped.startsWith('/') ? '' : '/'}${unescaped}`, code }
}

/** Holds the credentials for one call and refreshes the token once on a 401. */
class Session {
  changed = false
  private resources: Record<string, string> | null = null
  constructor(
    private ctx: StoreContext,
    public creds: Creds
  ) {}

  private async refresh() {
    const res = await fetch(`${storeApi(this.ctx)}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT, Authorization: `Bearer ${this.creds.accessToken}` },
      body: JSON.stringify({ AppVersion: APP_VERSION, ClientKey: CLIENT_KEY, PlatformId: PLATFORM_ID, RefreshToken: this.creds.refreshToken }),
      signal: timeout()
    })
    const body = await json(res, 'token refresh')
    this.creds = { ...this.creds, accessToken: String(body.AccessToken), refreshToken: String(body.RefreshToken) }
    this.changed = true
  }

  async get(url: string, extra: Record<string, string> = {}, retry = true): Promise<Response> {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Authorization: `Bearer ${this.creds.accessToken}`, ...extra }, signal: timeout() })
    if (res.status === 401 && retry) {
      await this.refresh()
      return this.get(url, extra, false)
    }
    return res
  }

  async resource(name: string) {
    if (!this.resources) {
      const body = await json(await this.get(`${storeApi(this.ctx)}/v1/initialization`), 'start-up')
      this.resources = (body.Resources ?? {}) as Record<string, string>
    }
    const url = this.resources[name]
    if (!url) throw new Error(`Kobo did not say where to find "${name}"`)
    // Tests point the whole store at a stand-in; keep its paths but use its host.
    return this.ctx.endpoints?.api ? url.replace(/^https:\/\/[^/]+/, this.ctx.endpoints.api) : url
  }

  updated() {
    return this.changed ? (this.creds as unknown as StoreCredentials) : undefined
  }
}

function readCreds(ctx: StoreContext): Creds {
  const c = ctx.credentials as Partial<Creds> | undefined
  if (!c?.deviceId || !c.userId || !c.accessToken) throw new Error(`${STORE_ERRORS.signIn} This Kobo account needs to be linked again`)
  return c as Creds
}

/** The AES key for this device and account; it unwraps each book's content keys. */
export function deviceKey(deviceId: string, userId: string) {
  return Buffer.from(createHash('sha256').update(deviceId + userId).digest('hex').slice(32), 'hex')
}

export function unwrapKeys(keys: { Name: string; Value: string }[], deviceId: string, userId: string) {
  const key = deviceKey(deviceId, userId)
  const out: Record<string, string> = {}
  for (const k of keys) {
    const d = createDecipheriv('aes-128-ecb', key, null)
    d.setAutoPadding(false)
    out[k.Name] = Buffer.concat([d.update(Buffer.from(k.Value, 'base64')), d.final()]).toString('base64')
  }
  return out
}

interface Contributor {
  Name?: string
  Role?: string
}

export function toItem(entry: Record<string, unknown>): StoreItem | null {
  const ent = (entry.NewEntitlement ?? entry.ChangedEntitlement) as Record<string, unknown> | undefined
  if (!ent) return null
  const audio = !!ent.AudiobookMetadata
  const meta = (ent.BookMetadata ?? ent.AudiobookMetadata) as Record<string, unknown> | undefined
  const right = (ent.BookEntitlement ?? ent.AudiobookEntitlement ?? {}) as { Accessibility?: string; IsLocked?: boolean; IsRemoved?: boolean; Created?: string }
  if (!meta) return null
  // Saved previews and refunded books are not purchases.
  if (right.Accessibility === 'Preview' || right.IsLocked) return null
  const roles = (meta.ContributorRoles ?? []) as Contributor[]
  const authors = roles.filter((c) => c.Role === 'Author').map((c) => c.Name!).filter(Boolean)
  if (!authors.length && roles[0]?.Name) authors.push(roles[0].Name)
  const narrators = roles.filter((c) => c.Role === 'Narrator').map((c) => c.Name!).filter(Boolean)
  const series = meta.Series as { Name?: string; Number?: string; NumberFloat?: number } | undefined
  const urls = (meta.ContentUrls ?? meta.DownloadUrls ?? []) as unknown[]
  const id = String(meta.RevisionId ?? meta.Id)
  const reading = (ent.ReadingState as { CurrentBookmark?: { ProgressPercent?: number } } | undefined)?.CurrentBookmark?.ProgressPercent
  return {
    storeId: id,
    kind: audio ? 'audiobook' : 'ebook',
    title: String(meta.Title ?? id),
    subtitle: (meta.SubTitle as string) || undefined,
    authors,
    narrators,
    series: series?.Name ? [{ name: series.Name, position: series.Number ?? (series.NumberFloat ? String(series.NumberFloat) : undefined) }] : [],
    publisher: (meta.Publisher as { Name?: string })?.Name,
    language: (meta.Language as string) || undefined,
    releaseDate: (meta.PublicationDate as string)?.slice(0, 10),
    isbn: (meta.Isbn as string) || undefined,
    description: (meta.Description as string)?.replace(/<[^>]+>/g, '').trim() || undefined,
    runtimeSec: typeof meta.Duration === 'number' ? meta.Duration : undefined,
    purchasedAt: right.Created,
    coverUrl: meta.CoverImageId ? `https://cdn.kobo.com/book-images/${meta.CoverImageId}/500/750/90/False/image.jpg` : undefined,
    progress: typeof reading === 'number' ? reading / 100 : undefined,
    downloadable: !right.IsRemoved,
    unavailableReason: right.IsRemoved ? 'Archived on Kobo. Restore it on kobo.com first, then sync again.' : undefined,
    extra: { audio, urls }
  }
}

interface ContentUrl {
  DrmType?: string
  DRMType?: string
  UrlFormat?: string
  Format?: string
  DownloadUrl?: string
  Url?: string
}

/** Kobo download links need the account's token on Kobo's own hosts and a payer header on storage hosts. */
function partFor(url: string, creds: Creds, ext: string): DownloadPart {
  let u = url
  if (!/amazonaws\.com/.test(u)) {
    const parsed = new URL(u)
    parsed.searchParams.delete('b')
    u = parsed.toString()
  }
  const headers: Record<string, string> = { 'x-amz-request-payer': 'requester', 'User-Agent': USER_AGENT }
  if (/(^|\.)kobo\.com$/.test(new URL(u).hostname) && !/amazonaws\.com/.test(u)) headers.Authorization = `Bearer ${creds.accessToken}`
  return { url: u, headers, ext }
}

const drmOf = (u: ContentUrl) => u.DrmType ?? u.DRMType ?? 'None'

const store: Store = {
  async begin(ctx) {
    const deviceId = hex(64)
    const serialNumber = hex(32)
    await authDevice(ctx, deviceId, serialNumber)
    const params = new URLSearchParams({
      pwspid: PLATFORM_ID,
      wsa: 'Kobo',
      pwsdid: deviceId,
      pwsav: APP_VERSION,
      pwsdm: PLATFORM_ID,
      pwspos: '3.0.35+',
      pwspov: 'NA'
    })
    const res = await fetch(`${authSite(ctx)}/ActivateOnWeb?${params}`, { headers: { 'User-Agent': USER_AGENT }, signal: timeout() })
    if (!res.ok) throw new Error(`Kobo's activation page failed (${res.status})`)
    const { pollUrl, code } = parseActivationPage(await res.text(), authSite(ctx))
    return {
      kind: 'activation-code',
      url: 'https://www.kobo.com/activate',
      code,
      pollAfter: 5,
      message: 'Open kobo.com/activate, sign in if asked, and enter this code. This page carries on by itself once you have.',
      state: { deviceId, serial: serialNumber, pollUrl, code }
    }
  },

  async finish(ctx, state, input: SignInInput): Promise<SignInStep> {
    void input
    const res = await fetch(String(state.pollUrl), { method: 'POST', headers: { 'User-Agent': USER_AGENT }, signal: timeout() })
    const body = await json(res, 'activation check')
    if (body.Status !== 'Complete') {
      return { kind: 'activation-code', url: 'https://www.kobo.com/activate', code: String(state.code), pollAfter: 5, state, message: 'Waiting for the code to be entered on kobo.com.' }
    }
    const redirect = new URL(String(body.RedirectUrl))
    const userId = redirect.searchParams.get('userId')
    const userKey = redirect.searchParams.get('userKey')
    const email = redirect.searchParams.get('email')
    if (!userId || !userKey) throw new Error('Kobo finished the activation but did not say which account it was')
    const tokens = await authDevice(ctx, String(state.deviceId), String(state.serial), userKey)
    const credentials: Creds = {
      deviceId: String(state.deviceId),
      serial: String(state.serial),
      userId,
      userKey: tokens.userKey ?? userKey,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken
    }
    return { kind: 'done', credentials: credentials as unknown as StoreCredentials, account: { name: email ?? 'Kobo' } }
  },

  async library(ctx, cursor): Promise<LibraryPage> {
    const s = new Session(ctx, readCreds(ctx))
    const res = await s.get(await s.resource('library_sync'), cursor ? { 'x-kobo-synctoken': cursor } : {})
    const body = (await json(res, 'library')) as unknown as Record<string, unknown>[]
    const items = (Array.isArray(body) ? body : []).map(toItem).filter((i): i is StoreItem => !!i)
    const more = res.headers.get('x-kobo-sync') === 'continue'
    return { items, cursor: more ? (res.headers.get('x-kobo-synctoken') ?? undefined) : undefined, credentials: s.updated() }
  },

  async download(ctx, productId, options: DownloadOptions): Promise<DownloadPlan> {
    const s = new Session(ctx, readCreds(ctx))
    const extra = (options.extra ?? {}) as { audio?: boolean; urls?: ContentUrl[] }
    if (extra.audio) {
      const link = (extra.urls ?? []).map((u) => u.DownloadUrl ?? u.Url).find(Boolean)
      if (!link) throw new Error('Kobo gave no download address for this audiobook. If it is archived, restore it on kobo.com and sync again.')
      const p = partFor(link, s.creds, 'json')
      const manifest = (await json(await fetch(p.url, { headers: p.headers, signal: timeout() }), 'audiobook manifest')) as { Spine?: { Id: number | string; Url: string; FileExtension?: string }[] }
      const spine = [...(manifest.Spine ?? [])].sort((a, b) => Number(a.Id) - Number(b.Id))
      if (!spine.length) throw new Error('The audiobook manifest lists no files')
      return { parts: spine.map((f) => partFor(f.Url, s.creds, (f.FileExtension ?? 'mp3').toLowerCase())), unlock: { kind: 'none' }, credentials: s.updated() }
    }
    const access = await json(await s.get(`${(await s.resource('content_access_book')).replace('{ProductId}', encodeURIComponent(productId))}?DisplayProfile=Android`), 'book access')
    let urls = (access.ContentUrls ?? access.DownloadUrls ?? []) as ContentUrl[]
    // Some titles only list their files in the library sync.
    if (!urls.length) urls = extra.urls ?? []
    if (!urls.length) throw new Error('Kobo gave no download address. If the book is archived, restore it on kobo.com and sync again.')
    const usable = urls.find((u) => ['KDRM', 'None'].includes(drmOf(u)) && (u.DownloadUrl ?? u.Url))
    if (!usable) {
      const adobe = urls.some((u) => drmOf(u) === 'AdobeDrm')
      return {
        parts: [],
        unlock: { kind: 'unsupported', reason: adobe ? 'Kobo only offers this book with Adobe DRM, which this server does not remove' : `No supported format (${urls.map((u) => `${drmOf(u)}/${u.UrlFormat ?? u.Format}`).join(', ')})` },
        credentials: s.updated()
      }
    }
    const keys = (access.ContentKeys ?? []) as { Name: string; Value: string }[]
    const drm = drmOf(usable)
    return {
      parts: [partFor((usable.DownloadUrl ?? usable.Url)!, s.creds, 'epub')],
      unlock: drm === 'KDRM' ? { kind: 'kdrm', keys: unwrapKeys(keys, s.creds.deviceId, s.creds.userId) } : { kind: 'none' },
      credentials: s.updated()
    }
  },

  async signOut() {
    // Kobo keeps no list of devices to remove; forgetting the tokens is enough.
  },

  async test(ctx) {
    const checks: { name: string; ok: boolean | null; detail: string }[] = []
    let s: Session
    try {
      s = new Session(ctx, readCreds(ctx))
      await s.resource('library_sync')
      checks.push({ name: 'sign-in', ok: true, detail: 'The saved sign-in works' })
    } catch (err) {
      checks.push({ name: 'sign-in', ok: false, detail: (err as Error).message.replace(STORE_ERRORS.signIn, '').trim() })
      return { checks }
    }
    try {
      const res = await s.get(await s.resource('library_sync'))
      await json(res, 'library')
      checks.push({ name: 'library', ok: true, detail: 'The library answers' })
    } catch (err) {
      checks.push({ name: 'library', ok: false, detail: (err as Error).message })
    }
    return { checks, credentials: s.updated() }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('store', store)
  }
}
export default plugin
