import { createDecipheriv, createHash, randomBytes, sign } from 'node:crypto'
import type { DownloadOptions, DownloadPlan, LibraryPage, Plugin, PluginManifest, SignInInput, SignInStep, Store, StoreContext, StoreCredentials, StoreItem } from '@biblionox/sdk'
import { STORE_ERRORS } from '@biblionox/sdk'

export const manifest: PluginManifest = {
  id: 'builtin.audible',
  name: 'Audible',
  version: '1.0.0',
  sdk: 1,
  description: 'Imports audiobooks you bought on Audible into your library as a personal backup. Signs in as a phone app would; your password never reaches this server.',
  provides: ['store'],
  permissions: ['network', 'secrets']
}

/** Each Audible region: its web domain and marketplace id. */
export const REGIONS: Record<string, { name: string; domain: string; marketplace: string }> = {
  us: { name: 'United States', domain: 'com', marketplace: 'AF2M0KC94RCEA' },
  uk: { name: 'United Kingdom', domain: 'co.uk', marketplace: 'A2I9A3Q2GNFNGQ' },
  de: { name: 'Germany', domain: 'de', marketplace: 'AN7V1F1VY261K' },
  fr: { name: 'France', domain: 'fr', marketplace: 'A2728XDNODOQ8T' },
  ca: { name: 'Canada', domain: 'ca', marketplace: 'A2CQZ5RBY40XE' },
  it: { name: 'Italy', domain: 'it', marketplace: 'A2N7FU2W2BU2ZC' },
  au: { name: 'Australia', domain: 'com.au', marketplace: 'AN7EY7DTAW63G' },
  in: { name: 'India', domain: 'in', marketplace: 'AJO3FBRUE6J4S' },
  jp: { name: 'Japan', domain: 'co.jp', marketplace: 'A1QAP3MOU4173J' },
  es: { name: 'Spain', domain: 'es', marketplace: 'ALMIKO4SZCSAR' },
  br: { name: 'Brazil', domain: 'com.br', marketplace: 'A10J1VAYUDTYRN' }
}

// The device this server registers as. Amazon lists it under the account's devices.
const DEVICE_TYPE = 'A2CZJZGLK2JJVM'
const APP_VERSION = '4.60'
const OS_VERSION = '26.2'
const SOFTWARE_VERSION = '46000856'
const PAGE_SIZE = 200
const LIBRARY_GROUPS = [
  'contributors',
  'media',
  'product_attrs',
  'product_desc',
  'product_extended_attrs',
  'series',
  'relationships',
  'percent_complete',
  'pdf_url',
  'is_downloadable',
  'customer_rights'
].join(',')

interface Creds {
  adpToken: string
  privateKey: string
  accessToken: string
  refreshToken: string
  expires: number
  deviceSerial: string
  deviceType: string
  customerId: string
  domain: string
}

const region = (ctx: StoreContext, code = ctx.region) => {
  const r = REGIONS[code ?? 'us']
  if (!r) throw new Error(`Unknown Audible region: ${code}`)
  return r
}
const b64url = (b: Buffer) => b.toString('base64url')
const timeout = (ms = 25_000) => AbortSignal.timeout(ms)

// Hosts, overridable only by the server for tests against a stand-in store.
const signInBase = (ctx: StoreContext, domain: string) => ctx.endpoints?.signIn ?? `https://www.amazon.${domain}`
const authBase = (ctx: StoreContext, domain: string) => ctx.endpoints?.auth ?? `https://api.amazon.${domain}`
const apiBase = (ctx: StoreContext, domain: string) => ctx.endpoints?.api ?? `https://api.audible.${domain}`

function serial() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  return [...randomBytes(40)].map((b) => alphabet[b % alphabet.length]).join('')
}
const clientId = (deviceSerial: string) => Buffer.from(`${deviceSerial}#${DEVICE_TYPE}`).toString('hex')

/** The sign-in page address for a new device registration, with a PKCE challenge. */
export function signInUrl(ctx: StoreContext, deviceSerial: string, verifier: string) {
  const r = region(ctx)
  const code = ctx.region ?? 'us'
  const params = new URLSearchParams({
    'openid.oa2.response_type': 'code',
    'openid.oa2.code_challenge_method': 'S256',
    'openid.oa2.code_challenge': b64url(createHash('sha256').update(verifier).digest()),
    'openid.return_to': `https://www.amazon.${r.domain}/ap/maplanding`,
    'openid.assoc_handle': `amzn_audible_ios_${code}`,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    pageId: 'amzn_audible_ios',
    accountStatusPolicy: 'P1',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.mode': 'checkid_setup',
    'openid.ns.oa2': 'http://www.amazon.com/ap/ext/oauth/2',
    'openid.oa2.client_id': `device:${clientId(deviceSerial)}`,
    'openid.ns.pape': 'http://specs.openid.net/extensions/pape/1.0',
    marketPlaceId: r.marketplace,
    'openid.oa2.scope': 'device_auth_access',
    forceMobileLayout: 'true',
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.pape.max_auth_age': '0'
  })
  return `${signInBase(ctx, r.domain)}/ap/signin?${params}`
}

/** The authorization code from the address of the page the browser ended on. */
export function codeFromUrl(pasted: string) {
  let url: URL
  try {
    url = new URL(pasted.trim())
  } catch {
    throw new Error('That is not a web address. Copy the whole address from the browser’s address bar.')
  }
  const code = url.searchParams.get('openid.oa2.authorization_code')
  if (!code) throw new Error('That address has no sign-in code in it. Finish signing in first, then copy the address of the page you end on (it may say the page can’t be found).')
  return code
}

function readCreds(ctx: StoreContext): Creds {
  const c = ctx.credentials as Partial<Creds> | undefined
  if (!c?.adpToken || !c.privateKey || !c.refreshToken) throw new Error(`${STORE_ERRORS.signIn} This Audible account needs to be linked again`)
  return c as Creds
}

async function json(res: Response, what: string) {
  const text = await res.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    // Not JSON; reported below.
  }
  if (!res.ok) {
    const b = body as { message?: string; error_description?: string; response?: { error?: { message?: string } } } | null
    const why = b?.message ?? b?.error_description ?? b?.response?.error?.message ?? text.slice(0, 200)
    if (res.status === 401 || res.status === 403) throw new Error(`${STORE_ERRORS.signIn} Audible refused the sign-in (${what}): ${why}`)
    if (res.status === 429) throw new Error(`${STORE_ERRORS.throttled} Audible is limiting requests (${what})`)
    throw new Error(`Audible ${what} failed (${res.status}): ${why}`)
  }
  return body as Record<string, unknown>
}

/** Renews the access token when it has under five minutes left. Returns new credentials when it did. */
async function fresh(ctx: StoreContext, creds: Creds): Promise<Creds | null> {
  if (creds.accessToken && creds.expires - Date.now() / 1000 > 300) return null
  const res = await fetch(`${authBase(ctx, creds.domain)}/auth/token`, {
    method: 'POST',
    body: new URLSearchParams({
      app_name: 'Audible',
      app_version: APP_VERSION,
      source_token: creds.refreshToken,
      requested_token_type: 'access_token',
      source_token_type: 'refresh_token'
    }),
    signal: timeout()
  })
  const body = await json(res, 'token refresh')
  return { ...creds, accessToken: String(body.access_token), expires: Date.now() / 1000 + Number(body.expires_in ?? 3600) }
}

/** Signs a request with the device key, as the phone app does. */
export function signedHeaders(method: string, pathAndQuery: string, body: string, creds: Pick<Creds, 'adpToken' | 'privateKey'>, now = new Date()) {
  const date = now.toISOString()
  const data = `${method}\n${pathAndQuery}\n${date}\n${body}\n${creds.adpToken}`
  const signature = sign('sha256', Buffer.from(data), creds.privateKey).toString('base64')
  return { 'x-adp-token': creds.adpToken, 'x-adp-alg': 'SHA256withRSA:1.0', 'x-adp-signature': `${signature}:${date}` }
}

async function api(ctx: StoreContext, creds: Creds, method: 'GET' | 'POST', path: string, body?: unknown, domain = creds.domain) {
  const base = apiBase(ctx, domain)
  const url = new URL(base + path)
  const text = body === undefined ? '' : JSON.stringify(body)
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...signedHeaders(method, url.pathname + url.search, text, creds),
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
  }
  return json(await fetch(url, { method, headers, body: body === undefined ? undefined : text, signal: timeout() }), path.split('?')[0])
}

/** Unwraps the per-title key and iv from a licence voucher, using this device's identity. */
export function openVoucher(voucher: string, creds: Pick<Creds, 'deviceType' | 'deviceSerial' | 'customerId'>, asin: string): { key: string; iv: string } {
  const digest = createHash('sha256').update(`${creds.deviceType}${creds.deviceSerial}${creds.customerId}${asin}`, 'ascii').digest()
  const decipher = createDecipheriv('aes-128-cbc', digest.subarray(0, 16), digest.subarray(16))
  decipher.setAutoPadding(false)
  const plain = Buffer.concat([decipher.update(Buffer.from(voucher, 'base64')), decipher.final()])
    .toString('utf8')
    .replace(/\0+$/, '')
  try {
    const v = JSON.parse(plain) as { key?: string; iv?: string }
    if (v.key && v.iv) return { key: v.key, iv: v.iv }
  } catch {
    const m = /^\{"key":"([^"]*)","iv":"([^"]*)"/.exec(plain)
    if (m) return { key: m[1], iv: m[2] }
  }
  throw new Error('The licence for this title could not be read')
}

const names = (list: unknown) => (Array.isArray(list) ? list.map((x: { name?: string }) => x?.name).filter((n): n is string => !!n) : [])

export function toItem(raw: Record<string, unknown>, regionCode: string): StoreItem | null {
  const type = String(raw.content_delivery_type ?? '')
  // A podcast show is a container; its episodes come through as their own items.
  if (type === 'PodcastParent' || type === 'Periodical') return null
  const images = (raw.product_images ?? {}) as Record<string, string>
  const cover = images['500'] ?? Object.values(images)[0]
  const series = Array.isArray(raw.series)
    ? (raw.series as { title?: string; sequence?: string }[]).filter((s) => s.title).map((s) => ({ name: s.title!, position: s.sequence || undefined }))
    : []
  const rights = (raw.customer_rights ?? {}) as { is_consumable_offline?: boolean }
  const downloadable = raw.is_downloadable !== false && rights.is_consumable_offline !== false
  return {
    storeId: String(raw.asin),
    asin: String(raw.asin),
    kind: type === 'PodcastEpisode' ? 'podcast' : 'audiobook',
    title: String(raw.title ?? raw.asin),
    subtitle: (raw.subtitle as string) || undefined,
    authors: names(raw.authors),
    narrators: names(raw.narrators),
    series,
    publisher: (raw.publisher_name as string) || undefined,
    language: (raw.language as string) || undefined,
    releaseDate: (raw.release_date as string) || undefined,
    description: (raw.merchandising_summary as string)?.replace(/<[^>]+>/g, '').trim() || undefined,
    runtimeSec: raw.runtime_length_min ? Number(raw.runtime_length_min) * 60 : undefined,
    purchasedAt: (raw.purchase_date as string) || undefined,
    coverUrl: cover,
    progress: typeof raw.percent_complete === 'number' ? Math.min(1, raw.percent_complete / 100) : undefined,
    downloadable,
    unavailableReason: downloadable ? undefined : 'Audible does not offer this title for download',
    region: regionCode
  }
}

interface Chapter {
  title?: string
  start_offset_ms?: number
  length_ms?: number
  chapters?: Chapter[]
}
const flatten = (list: Chapter[] = []): { title: string; startMs: number; lengthMs: number }[] =>
  list.flatMap((c) => {
    const inner = flatten(c.chapters)
    // A chapter that holds others keeps only the time before its first child.
    const own = inner.length ? Math.max(0, (inner[0].startMs ?? 0) - (c.start_offset_ms ?? 0)) : (c.length_ms ?? 0)
    return [...(own > 0 ? [{ title: c.title ?? '', startMs: c.start_offset_ms ?? 0, lengthMs: own }] : []), ...inner]
  })

const store: Store = {
  async regions() {
    return Object.entries(REGIONS).map(([code, r]) => ({ code, name: r.name }))
  },

  async begin(ctx) {
    region(ctx)
    const deviceSerial = serial()
    const verifier = b64url(randomBytes(32))
    return {
      kind: 'external-url',
      url: signInUrl(ctx, deviceSerial, verifier),
      message:
        'Open the link and sign in to Amazon. When you end on a page that says it can’t be found, copy that page’s whole address and paste it here. Your password goes only to Amazon.',
      state: { deviceSerial, verifier, region: ctx.region ?? 'us' }
    }
  },

  async finish(ctx, state, input: SignInInput): Promise<SignInStep> {
    if (!input.pastedUrl) throw new Error('Paste the address of the page you ended on')
    const code = codeFromUrl(input.pastedUrl)
    const r = region(ctx, String(state.region ?? ctx.region))
    const deviceSerial = String(state.deviceSerial)
    const res = await fetch(`${authBase(ctx, r.domain)}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        requested_token_type: ['bearer', 'mac_dms', 'website_cookies', 'store_authentication_cookie'],
        cookies: { website_cookies: [], domain: `.amazon.${r.domain}` },
        registration_data: {
          domain: 'Device',
          app_version: APP_VERSION,
          device_serial: deviceSerial,
          device_type: DEVICE_TYPE,
          device_name: '%FIRST_NAME%%FIRST_NAME_POSSESSIVE_STRING%%DUPE_STRATEGY_1ST%Audible for iPhone',
          os_version: OS_VERSION,
          software_version: SOFTWARE_VERSION,
          device_model: 'iPhone',
          app_name: 'Audible'
        },
        auth_data: {
          client_id: clientId(deviceSerial),
          authorization_code: code,
          code_verifier: String(state.verifier),
          code_algorithm: 'SHA-256',
          client_domain: 'DeviceLegacy'
        },
        requested_extensions: ['device_info', 'customer_info']
      }),
      signal: timeout()
    })
    const body = await json(res, 'device registration')
    const ok = (body.response as { success?: Record<string, unknown> })?.success
    if (!ok) throw new Error('Audible did not accept the sign-in. Start again and paste the address straight away; the code in it only works for a few minutes.')
    const tokens = ok.tokens as { mac_dms: { adp_token: string; device_private_key: string }; bearer: { access_token: string; refresh_token: string; expires_in: string } }
    const ext = ok.extensions as { device_info: { device_serial_number: string; device_type: string }; customer_info: { user_id: string; name?: string; given_name?: string } }
    const credentials: Creds = {
      adpToken: tokens.mac_dms.adp_token,
      privateKey: tokens.mac_dms.device_private_key,
      accessToken: tokens.bearer.access_token,
      refreshToken: tokens.bearer.refresh_token,
      expires: Date.now() / 1000 + Number(tokens.bearer.expires_in ?? 3600),
      deviceSerial: ext.device_info.device_serial_number,
      deviceType: ext.device_info.device_type,
      customerId: ext.customer_info.user_id,
      domain: r.domain
    }
    return {
      kind: 'done',
      credentials: credentials as unknown as StoreCredentials,
      account: { name: ext.customer_info.name ?? ext.customer_info.given_name ?? 'Audible', region: String(state.region ?? ctx.region ?? 'us') }
    }
  },

  async library(ctx, cursor): Promise<LibraryPage> {
    let creds = readCreds(ctx)
    const renewed = await fresh(ctx, creds)
    if (renewed) creds = renewed
    // The cursor is "<region>:<page>"; each region is its own library.
    const regions = [ctx.region ?? 'us', ...(ctx.regions ?? []).filter((r) => r !== ctx.region)]
    const [regionCode, pageText] = (cursor ?? `${regions[0]}:1`).split(':')
    const page = Number(pageText) || 1
    const query = new URLSearchParams({ num_results: String(PAGE_SIZE), page: String(page), response_groups: LIBRARY_GROUPS, sort_by: '-PurchaseDate' })
    const body = await api(ctx, creds, 'GET', `/1.0/library?${query}`, undefined, region(ctx, regionCode).domain)
    const raw = (body.items ?? []) as Record<string, unknown>[]
    const items = raw.map((r) => toItem(r, regionCode)).filter((i): i is StoreItem => !!i)
    let next: string | undefined
    if (raw.length >= PAGE_SIZE) next = `${regionCode}:${page + 1}`
    else {
      const after = regions[regions.indexOf(regionCode) + 1]
      if (after) next = `${after}:1`
    }
    return { items, cursor: next, credentials: renewed ? (renewed as unknown as StoreCredentials) : undefined }
  },

  async download(ctx, asin, options: DownloadOptions): Promise<DownloadPlan> {
    let creds = readCreds(ctx)
    const renewed = await fresh(ctx, creds)
    if (renewed) creds = renewed
    const domain = region(ctx, options.region ?? ctx.region).domain
    const body = await api(
      ctx,
      creds,
      'POST',
      `/1.0/content/${encodeURIComponent(asin)}/licenserequest`,
      {
        supported_drm_types: ['Mpeg', 'Adrm'],
        quality: options.quality === 'normal' ? 'Normal' : 'High',
        consumption_type: 'Download',
        response_groups: 'last_position_heard,pdf_url,content_reference,chapter_info'
      },
      domain
    )
    const lic = (body.content_license ?? {}) as {
      status_code?: string
      message?: string
      drm_type?: string
      license_response?: string
      license_denial_reasons?: { rejectionReason?: string; message?: string }[]
      pdf_url?: string
      content_metadata?: { content_url?: { offline_url?: string }; chapter_info?: { chapters?: Chapter[] }; content_reference?: { content_format?: string } }
    }
    if (lic.status_code !== 'Granted') {
      const reasons = lic.license_denial_reasons ?? []
      const why = reasons.map((r) => r.message ?? r.rejectionReason).filter(Boolean).join('; ') || lic.message || 'no reason given'
      if (reasons.some((r) => /throttl/i.test(`${r.rejectionReason} ${r.message}`)) || /throttl/i.test(lic.message ?? '')) {
        throw new Error(`${STORE_ERRORS.throttled} Audible is limiting downloads for this account. It usually clears within a day or two.`)
      }
      throw new Error(`Audible refused the download licence: ${why}`)
    }
    const url = lic.content_metadata?.content_url?.offline_url
    if (!url) throw new Error('Audible gave no download address for this title')
    const plain = lic.drm_type === 'Mpeg'
    const plan: DownloadPlan = {
      parts: [{ url, ext: plain ? 'mp3' : 'aaxc' }],
      unlock: plain ? { kind: 'none' } : lic.license_response ? { kind: 'aaxc', ...openVoucher(lic.license_response, creds, asin) } : { kind: 'unsupported', reason: 'Audible sent no licence for this title' },
      chapters: flatten(lic.content_metadata?.chapter_info?.chapters).filter((c) => c.lengthMs > 0),
      credentials: renewed ? (renewed as unknown as StoreCredentials) : undefined
    }
    if (lic.pdf_url) plan.companionPdf = { url: lic.pdf_url, ext: 'pdf' }
    return plan
  },

  async signOut(ctx) {
    let creds = readCreds(ctx)
    creds = (await fresh(ctx, creds)) ?? creds
    const res = await fetch(`${authBase(ctx, creds.domain)}/auth/deregister`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-amz-access-token': creds.accessToken },
      body: JSON.stringify({ deregister_all_existing_accounts: false }),
      signal: timeout()
    })
    await json(res, 'device removal')
  },

  async test(ctx) {
    const checks: { name: string; ok: boolean | null; detail: string }[] = []
    let creds: Creds
    let renewed: Creds | null
    try {
      creds = readCreds(ctx)
      renewed = await fresh(ctx, creds)
      if (renewed) creds = renewed
      checks.push({ name: 'sign-in', ok: true, detail: 'The saved sign-in works' })
    } catch (err) {
      checks.push({ name: 'sign-in', ok: false, detail: (err as Error).message.replace(STORE_ERRORS.signIn, '').trim() })
      return { checks }
    }
    try {
      const body = await api(ctx, creds, 'GET', `/1.0/library?num_results=1&page=1&response_groups=product_desc`)
      checks.push({ name: 'library', ok: true, detail: `The library answers (${((body.items as unknown[]) ?? []).length ? 'has titles' : 'empty'})` })
    } catch (err) {
      checks.push({ name: 'library', ok: false, detail: (err as Error).message })
    }
    return { checks, credentials: renewed ? (renewed as unknown as StoreCredentials) : undefined }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('store', store)
  }
}
export default plugin
