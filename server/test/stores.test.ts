import { spawnSync } from 'node:child_process'
import { createCipheriv, createHash, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { unzipSync, zipSync, type Zippable } from 'fflate'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { epubMetadata } from '../src/acquisition/media.js'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { Edition, File, Holding, Library, StoreAccount, StoreTitle } from '../src/model/index.js'
import { codeFromUrl, openVoucher, signedHeaders, toItem as audibleItem } from '../src/plugins/builtin/audible.js'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin/index.js'
import { deviceKey, parseActivationPage, toItem as koboItem } from '../src/plugins/builtin/kobo-store.js'
import { PluginHost } from '../src/plugins/host.js'
import { setStoreEndpoints, STORE_IMPORT_ENV } from '../src/stores/accounts.js'
import { defineStoreJobs } from '../src/stores/jobs.js'
import { metadataFile, unlockArgs, unlockEpub } from '../src/stores/unlock.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'
import { makeEpub } from './helpers/epub.js'

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0

// ---- A stand-in for both stores in one small HTTP server ----

let base = ''
const files = tempDir('store-files')
const { privateKey: devicePem, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
const audibleState = { registered: null as null | { serial: string }, verifier: '', refreshes: 0, deregistered: 0, badSignatures: 0, throttle: new Set<string>() }
const AUDIBLE_CUSTOMER = 'amzn1.account.TESTCUSTOMER'
const AAXC_KEY = randomBytes(16).toString('hex')
const AAXC_IV = randomBytes(16).toString('hex')

const koboState = { deviceId: '', polls: 0, refreshes: 0, expireOnce: true, token: 'kobo-access-1' }
const KOBO_USER = 'kobo-user-42'
const contentKeys = new Map<string, Buffer>()

function tone(name: string, codec: 'aac' | 'mp3') {
  const out = path.join(files, name)
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', ...(codec === 'aac' ? ['-c:a', 'aac', '-f', 'mp4'] : ['-c:a', 'libmp3lame', '-f', 'mp3']), out])
  return out
}

/** A Kobo-style protected EPUB: each content file encrypted with its own key. */
let kepub: Buffer | null = null
function protectedEpub() {
  if (kepub) return kepub
  const plain = unzipSync(makeEpub('The Lantern Keeper', ['Light the lamp before the tide.'], false, 'Ada Brook'))
  const out: Zippable = {}
  for (const [name, data] of Object.entries(plain)) {
    if (name.endsWith('.xhtml') || name.endsWith('.opf')) {
      const key = randomBytes(16)
      contentKeys.set(name, key)
      const c = createCipheriv('aes-128-ecb', key, null)
      out[name] = Buffer.concat([c.update(data), c.final()])
    } else out[name] = name === 'mimetype' ? [data, { level: 0 }] : data
  }
  return (kepub = Buffer.from(zipSync(out)))
}

function wrappedKeys() {
  const dk = deviceKey(koboState.deviceId, KOBO_USER)
  return [...contentKeys.entries()].map(([Name, key]) => {
    const c = createCipheriv('aes-128-ecb', dk, null)
    c.setAutoPadding(false)
    return { Name, Value: Buffer.concat([c.update(key), c.final()]).toString('base64') }
  })
}

function voucher(serial: string, asin: string) {
  const digest = createHash('sha256').update(`A2CZJZGLK2JJVM${serial}${AUDIBLE_CUSTOMER}${asin}`).digest()
  let plain = Buffer.from(JSON.stringify({ key: AAXC_KEY, iv: AAXC_IV, refreshDate: '2027-01-01' }))
  plain = Buffer.concat([plain, Buffer.alloc((16 - (plain.length % 16)) % 16)])
  const c = createCipheriv('aes-128-cbc', digest.subarray(0, 16), digest.subarray(16))
  c.setAutoPadding(false)
  return Buffer.concat([c.update(plain), c.final()]).toString('base64')
}

const AUDIBLE_LIBRARY = [
  {
    asin: 'B0TESTBOOK',
    title: 'The Glass Orchard',
    authors: [{ name: 'Mira Vale' }],
    narrators: [{ name: 'Sam Reed' }],
    series: [{ title: 'Orchard Cycle', sequence: '1' }],
    content_delivery_type: 'SinglePartBook',
    runtime_length_min: 1,
    purchase_date: '2026-10-01T10:00:00Z',
    release_date: '2025-05-02',
    product_images: { '500': 'https://example.invalid/cover.jpg' },
    is_downloadable: true
  },
  { asin: 'B0THROTTLE', title: 'Second Wind', authors: [{ name: 'Mira Vale' }], content_delivery_type: 'SinglePartBook', purchase_date: '2026-09-01T10:00:00Z' },
  { asin: 'B0SHOW', title: 'A Podcast Show', content_delivery_type: 'PodcastParent' },
  { asin: 'B0NODL', title: 'Plus Catalogue Title', authors: [{ name: 'Lee Park' }], content_delivery_type: 'SinglePartBook', customer_rights: { is_consumable_offline: false } }
]

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', base)
  const send = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': typeof payload === 'string' ? 'text/html' : 'application/json', ...headers })
    res.end(typeof payload === 'string' ? payload : JSON.stringify(payload))
  }
  const p = url.pathname

  // Audible: sign-in, tokens and the signed API.
  if (p === '/audible-auth/auth/register') {
    const b = JSON.parse(await body(req))
    if (b.auth_data.authorization_code !== 'GOODCODE') return send(400, { response: { error: { message: 'bad code' } } })
    audibleState.verifier = b.auth_data.code_verifier
    audibleState.registered = { serial: b.registration_data.device_serial }
    return send(200, {
      response: {
        success: {
          tokens: { mac_dms: { adp_token: '{enc:x}{key:y}{iv:z}{name:n}{serial:Mg==}', device_private_key: devicePem }, bearer: { access_token: 'atk-1', refresh_token: 'rtk-1', expires_in: '3600' } },
          extensions: { device_info: { device_serial_number: b.registration_data.device_serial, device_type: 'A2CZJZGLK2JJVM' }, customer_info: { user_id: AUDIBLE_CUSTOMER, name: 'Test Listener' } }
        }
      }
    })
  }
  if (p === '/audible-auth/auth/token') {
    audibleState.refreshes++
    return send(200, { access_token: `atk-${audibleState.refreshes + 1}`, expires_in: 3600 })
  }
  if (p === '/audible-auth/auth/deregister') {
    audibleState.deregistered++
    return send(200, { response: { success: {} } })
  }
  if (p.startsWith('/audible-api/')) {
    const text = await body(req)
    const sig = String(req.headers['x-adp-signature'] ?? '')
    const [b64, date] = [sig.slice(0, sig.indexOf(':')), sig.slice(sig.indexOf(':') + 1)]
    const signedPath = url.pathname + url.search
    const ok = verify('sha256', Buffer.from(`${req.method}\n${signedPath}\n${date}\n${text}\n${req.headers['x-adp-token']}`), createPublicKey(publicKey), Buffer.from(b64, 'base64'))
    if (!ok) {
      audibleState.badSignatures++
      return send(403, { message: 'bad signature' })
    }
    const api = p.slice('/audible-api'.length)
    if (api === '/1.0/library') {
      const page = Number(url.searchParams.get('page'))
      return send(200, { items: page === 1 ? AUDIBLE_LIBRARY : [] })
    }
    const lic = /^\/1\.0\/content\/([^/]+)\/licenserequest$/.exec(api)
    if (lic) {
      const asin = lic[1]
      if (audibleState.throttle.has(asin)) return send(200, { content_license: { status_code: 'Denied', message: 'Denied', license_denial_reasons: [{ rejectionReason: 'CustomerThrottled', message: 'Too many requests' }] } })
      return send(200, {
        content_license: {
          asin,
          status_code: 'Granted',
          drm_type: 'Adrm',
          license_response: voucher(audibleState.registered!.serial, asin),
          content_metadata: {
            content_url: { offline_url: `${base}/files/book.aaxc` },
            content_reference: { content_format: 'AAX_44_128' },
            chapter_info: {
              chapters: [
                { title: 'Opening Credits', start_offset_ms: 0, length_ms: 1000 },
                { title: 'Chapter One', start_offset_ms: 1000, length_ms: 3000 }
              ]
            }
          }
        }
      })
    }
  }

  // Kobo: device sign-in, activation, start-up resources, library sync and book access.
  if (p === '/kobo-api/v1/auth/device') {
    const b = JSON.parse(await body(req))
    koboState.deviceId = b.DeviceId
    return send(200, { TokenType: 'Bearer', AccessToken: koboState.token, RefreshToken: 'kobo-refresh-1', ...(b.UserKey ? { UserKey: b.UserKey } : {}) })
  }
  if (p === '/kobo-api/v1/auth/refresh') {
    koboState.refreshes++
    koboState.token = `kobo-access-${koboState.refreshes + 1}`
    return send(200, { TokenType: 'Bearer', AccessToken: koboState.token, RefreshToken: 'kobo-refresh-2' })
  }
  if (p === '/kobo-auth/ActivateOnWeb') {
    return send(200, `<html><div data-poll-endpoint="/ActivateOnWeb/Poll?x=1&amp;y=2"></div><img src="https://example.invalid/qrcodegenerator/generate?url=https%3A%2F%2Fkobo.com%2Factivate%26code%3D481516"></html>`)
  }
  if (p === '/kobo-auth/ActivateOnWeb/Poll') {
    koboState.polls++
    if (koboState.polls < 2) return send(200, { Status: 'Pending' })
    return send(200, { Status: 'Complete', RedirectUrl: `https://example.invalid/done?userId=${KOBO_USER}&userKey=ukey-1&email=Shelf%20Reader` })
  }
  if (p.startsWith('/kobo-api/')) {
    if (req.headers.authorization !== `Bearer ${koboState.token}`) return send(401, { error: 'expired' })
    // The first authorised call after linking sees an expired token, to test the refresh.
    if (koboState.expireOnce && p === '/kobo-api/v1/library/sync') {
      koboState.expireOnce = false
      return send(401, { error: 'expired' })
    }
    if (p === '/kobo-api/v1/initialization') {
      return send(200, { Resources: { library_sync: 'https://storeapi.kobo.com/v1/library/sync', content_access_book: 'https://storeapi.kobo.com/v1/products/books/{ProductId}/access' } })
    }
    if (p === '/kobo-api/v1/library/sync') {
      const second = req.headers['x-kobo-synctoken'] === 'page2'
      const entries = second
        ? [{ NewEntitlement: { BookEntitlement: { Accessibility: 'Full', IsRemoved: true }, BookMetadata: { RevisionId: 'rev-archived', Title: 'Archived Tale', ContributorRoles: [{ Name: 'Ada Brook', Role: 'Author' }] } } }]
        : [
            { NewEntitlement: { BookEntitlement: { Accessibility: 'Full', Created: '2026-08-01T00:00:00Z' }, BookMetadata: { RevisionId: 'rev-lantern', Title: 'The Lantern Keeper', ContributorRoles: [{ Name: 'Ada Brook', Role: 'Author' }], Isbn: '9780000000001', Series: { Name: 'Harbour Lights', Number: '2' } } } },
            { NewEntitlement: { BookEntitlement: { Accessibility: 'Preview' }, BookMetadata: { RevisionId: 'rev-preview', Title: 'Just a Preview' } } }
          ]
      return send(200, entries, second ? {} : { 'x-kobo-sync': 'continue', 'x-kobo-synctoken': 'page2' })
    }
    const access = /^\/kobo-api\/v1\/products\/books\/([^/]+)\/access$/.exec(p)
    if (access) {
      return send(200, { ContentUrls: [{ DrmType: 'KDRM', UrlFormat: 'EPUB3', DownloadUrl: `${base}/files/lantern.kepub?b=strip-me` }], ContentKeys: wrappedKeys() })
    }
  }

  if (p === '/files/book.aaxc' || p === '/files/lantern.kepub') {
    const data = p.endsWith('.aaxc') ? readFileSync(path.join(files, 'book.aaxc')) : protectedEpub()
    if (p.endsWith('.kepub') && (url.searchParams.has('b') || req.headers['x-amz-request-payer'] !== 'requester')) return send(400, { error: 'unexpected request' })
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length) })
    return res.end(data)
  }
  send(404, { error: `no route ${p}` })
}

// ---- Setup ----

let server: Server
let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let member: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
const host = new PluginHost({ folder: tempDir('store-plugins'), builtins: BUILTIN_PLUGINS, timeoutMs: 15_000 })
const queue = new JobQueue()
const books = tempDir('store-books')
const audio = tempDir('store-audio')

beforeAll(async () => {
  server = createServer((req, res) => void handle(req, res).catch((e) => (res.writeHead(500), res.end(String(e)))))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  if (hasFfmpeg) {
    const t = tone('book.m4a', 'aac')
    copyFileSync(t, path.join(files, 'book.aaxc'))
  }
  sequelize = await freshDatabase()
  await host.discover()
  defineStoreJobs(queue, sequelize, host, { reschedule: false })
  app = createApp(sequelize, { queue, plugins: host })
  admin = await userWithToken('store-admin')
  member = await userWithToken('store-member', 'user')
  guest = await userWithToken('store-guest', 'guest')
  await Library.create({ name: 'Books', type: 'books', folders: [books] })
  await Library.create({ name: 'Audiobooks', type: 'audiobooks', folders: [audio] })
  setStoreEndpoints('builtin.audible', { signIn: `${base}/audible-signin`, auth: `${base}/audible-auth`, api: `${base}/audible-api` })
  setStoreEndpoints('builtin.kobo-store', { api: `${base}/kobo-api`, auth: `${base}/kobo-auth` })
})

afterAll(async () => {
  delete process.env[STORE_IMPORT_ENV]
  await host.close()
  await new Promise((r) => server.close(r))
  await sequelize.close()
})

// ---- Pure pieces ----

describe('store plugin pieces', () => {
  it('signs requests so the signature verifies with the device key', () => {
    const h = signedHeaders('GET', '/1.0/library?page=1', '', { adpToken: 'tok', privateKey: devicePem }, new Date('2026-12-09T10:00:00.000Z'))
    const [sig, date] = [h['x-adp-signature'].slice(0, h['x-adp-signature'].indexOf(':')), h['x-adp-signature'].slice(h['x-adp-signature'].indexOf(':') + 1)]
    expect(date).toBe('2026-12-09T10:00:00.000Z')
    expect(verify('sha256', Buffer.from(`GET\n/1.0/library?page=1\n${date}\n\ntok`), createPublicKey(publicKey), Buffer.from(sig, 'base64'))).toBe(true)
  })

  it('reads the sign-in code from a pasted address and explains a wrong paste', () => {
    expect(codeFromUrl('https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ABC123&x=1')).toBe('ABC123')
    expect(() => codeFromUrl('not a url')).toThrow(/address bar/)
    expect(() => codeFromUrl('https://www.amazon.com/ap/signin')).toThrow(/no sign-in code/)
  })

  it('opens a licence voucher with the device identity', () => {
    const v = voucher('SERIAL123', 'B0X')
    expect(openVoucher(v, { deviceType: 'A2CZJZGLK2JJVM', deviceSerial: 'SERIAL123', customerId: AUDIBLE_CUSTOMER }, 'B0X')).toEqual({ key: AAXC_KEY, iv: AAXC_IV })
    expect(() => openVoucher(v, { deviceType: 'A2CZJZGLK2JJVM', deviceSerial: 'OTHER', customerId: AUDIBLE_CUSTOMER }, 'B0X')).toThrow()
  })

  it('maps store library entries', () => {
    expect(audibleItem(AUDIBLE_LIBRARY[0], 'us')).toMatchObject({ storeId: 'B0TESTBOOK', kind: 'audiobook', authors: ['Mira Vale'], narrators: ['Sam Reed'], series: [{ name: 'Orchard Cycle', position: '1' }], runtimeSec: 60, downloadable: true })
    expect(audibleItem(AUDIBLE_LIBRARY[2], 'us')).toBeNull()
    expect(audibleItem(AUDIBLE_LIBRARY[3], 'us')).toMatchObject({ downloadable: false })
    expect(koboItem({ NewEntitlement: { BookEntitlement: { Accessibility: 'Preview' }, BookMetadata: { RevisionId: 'x', Title: 'y' } } })).toBeNull()
    expect(koboItem({ NewEntitlement: { BookEntitlement: { IsRemoved: true }, BookMetadata: { RevisionId: 'x', Title: 'y' } } })).toMatchObject({ downloadable: false, unavailableReason: expect.stringContaining('Archived') })
  })

  it('reads the Kobo activation page', () => {
    const r = parseActivationPage('<div data-poll-endpoint="/Poll?a=1&amp;b=2"></div>qrcodegenerator/generate?u=x%26code%3D123456', 'https://auth.example')
    expect(r).toEqual({ pollUrl: 'https://auth.example/Poll?a=1&b=2', code: '123456' })
    expect(() => parseActivationPage('<html></html>', 'https://auth.example')).toThrow(/changed/)
  })

  it('builds unlock options only from well-formed keys', () => {
    expect(unlockArgs({ kind: 'aaxc', key: 'a'.repeat(32), iv: 'b'.repeat(32) })).toEqual(['-audible_key', 'a'.repeat(32), '-audible_iv', 'b'.repeat(32)])
    expect(() => unlockArgs({ kind: 'aaxc', key: '-i /etc/passwd', iv: 'b'.repeat(32) })).toThrow()
    expect(unlockArgs({ kind: 'aax', activationBytes: '1a2b3c4d' })).toEqual(['-activation_bytes', '1a2b3c4d'])
    expect(unlockArgs({ kind: 'none' })).toEqual([])
    expect(metadataFile({ title: 'A=B', authors: ['X'], narrators: [] }, [{ title: 'One', startMs: 0, lengthMs: 500 }])).toContain('title=A\\=B')
  })

  it('removes per-file encryption from an EPUB and rejects a wrong key', () => {
    const dir = tempDir('store-unlock')
    const src = path.join(dir, 'in.epub')
    writeFileSync(src, protectedEpub())
    const keys = Object.fromEntries([...contentKeys.entries()].map(([n, k]) => [n, k.toString('base64')]))
    unlockEpub(src, keys, path.join(dir, 'out.epub'))
    expect(epubMetadata(path.join(dir, 'out.epub'))?.title).toBe('The Lantern Keeper')
    const wrong = Object.fromEntries(Object.keys(keys).map((n) => [n, randomBytes(16).toString('base64')]))
    expect(() => unlockEpub(src, wrong, path.join(dir, 'bad.epub'))).toThrow()
  })
})

// ---- Through the API ----

describe('store import gate', () => {
  it('is off unless the server enables it, and needs the notice accepted', async () => {
    delete process.env[STORE_IMPORT_ENV]
    const off = await request(app).get('/api/v2/stores').set(admin.auth)
    expect(off.body).toMatchObject({ enabled: false, acknowledged: null, types: [] })
    expect((await request(app).get('/api/v2/stores/accounts').set(admin.auth)).body.error).toMatch(/switched off/)
    process.env[STORE_IMPORT_ENV] = 'on'
    const on = await request(app).get('/api/v2/stores').set(admin.auth)
    expect(on.body.enabled).toBe(true)
    expect(on.body.types.map((t: { pluginId: string }) => t.pluginId)).toEqual(expect.arrayContaining(['builtin.audible', 'builtin.kobo-store']))
    expect((await request(app).get('/api/v2/stores/accounts').set(admin.auth)).body.error).toMatch(/notice/)
    expect((await request(app).post('/api/v2/stores/acknowledge').set(member.auth).send({ accept: true })).status).toBe(403)
    expect((await request(app).post('/api/v2/stores/acknowledge').set(admin.auth).send({})).status).toBe(400)
    expect((await request(app).post('/api/v2/stores/acknowledge').set(admin.auth).send({ accept: true })).status).toBe(200)
    expect((await request(app).get('/api/v2/stores/accounts').set(admin.auth)).body.accounts).toEqual([])
    expect((await request(app).get('/api/v2/stores').set(guest.auth)).status).toBe(403)
  })
})

describe('Kobo', () => {
  let accountId = ''

  it('links an account with an activation code, without a password', async () => {
    const begin = await request(app).post('/api/v2/stores/accounts').set(member.auth).send({ pluginId: 'builtin.kobo-store' })
    expect(begin.status).toBe(201)
    expect(begin.body.step).toMatchObject({ kind: 'activation-code', code: '481516' })
    expect(JSON.stringify(begin.body)).not.toContain('pollUrl')
    accountId = begin.body.account.id
    const waiting = await request(app).post(`/api/v2/stores/accounts/${accountId}/link`).set(member.auth).send({ poll: true })
    expect(waiting.body.step?.kind, JSON.stringify(waiting.body)).toBe('activation-code')
    const done = await request(app).post(`/api/v2/stores/accounts/${accountId}/link`).set(member.auth).send({ poll: true })
    expect(done.body.step.kind).toBe('done')
    expect(done.body.account).toMatchObject({ status: 'linked', name: 'Shelf Reader' })
    // The sign-in is stored encrypted.
    const row = await StoreAccount.findByPk(accountId)
    expect(String(row!.get('credentials'))).toMatch(/^enc:v1:/)
    expect(String(row!.get('credentials'))).not.toContain('kobo-access')
    // Another member can't see it; an admin can.
    const other = await userWithToken('store-other', 'user')
    expect((await request(app).get('/api/v2/stores/accounts').set(other.auth)).body.accounts).toEqual([])
    expect((await request(app).get('/api/v2/stores/accounts').set(admin.auth)).body.accounts).toHaveLength(1)
  })

  it('syncs the library, refreshing an expired token, and files titles as store copies', async () => {
    await queue.drain()
    const titles = (await request(app).get(`/api/v2/stores/titles?accountId=${accountId}`).set(member.auth)).body.titles
    expect(titles.map((t: { title: string }) => t.title).sort()).toEqual(['Archived Tale', 'The Lantern Keeper'])
    expect(koboState.refreshes).toBe(1)
    const lantern = titles.find((t: { title: string }) => t.title === 'The Lantern Keeper')
    expect(lantern).toMatchObject({ status: 'new', kind: 'ebook', authors: ['Ada Brook'] })
    expect(titles.find((t: { title: string }) => t.title === 'Archived Tale')).toMatchObject({ status: 'unavailable', unavailableReason: expect.stringContaining('Archived') })
    const holding = await Holding.findOne({ where: { kind: 'store', store: 'kobo', storeRef: 'rev-lantern' } })
    expect(holding).not.toBeNull()
    const edition = await Edition.findByPk(holding!.get('editionId') as string)
    expect(edition!.get('isbn')).toBe('9780000000001')
    // Syncing again changes nothing.
    const holdings = await Holding.count({ where: { kind: 'store', store: 'kobo' } })
    expect(holdings).toBe(2)
    await request(app).post(`/api/v2/stores/accounts/${accountId}/sync`).set(member.auth)
    await queue.drain()
    expect(await StoreTitle.count({ where: { accountId } })).toBe(2)
    expect(await Holding.count({ where: { kind: 'store', store: 'kobo' } })).toBe(holdings)
  })

  it('downloads a protected ebook, removes the protection and files it next to the store copy', async () => {
    const lantern = await StoreTitle.findOne({ where: { accountId, storeId: 'rev-lantern' } })
    const r = await request(app).post('/api/v2/stores/titles/download').set(member.auth).send({ ids: [lantern!.get('id')] })
    expect(r.body.queued).toHaveLength(1)
    await queue.drain()
    await lantern!.reload()
    expect(lantern!.get('error')).toBeNull()
    expect(lantern!.get('status')).toBe('imported')
    const local = await Holding.findByPk(lantern!.get('localHoldingId') as string)
    expect(local!.get('editionId')).toBe((await Holding.findByPk(lantern!.get('storeHoldingId') as string))!.get('editionId'))
    const file = await File.findOne({ where: { holdingId: local!.get('id') } })
    expect(String(file!.get('path')).startsWith(books)).toBe(true)
    expect(epubMetadata(String(file!.get('path')))?.title).toBe('The Lantern Keeper')
    expect(String(file!.get('path'))).toContain(path.join('Ada Brook', 'Harbour Lights'))
  })

  it('will not queue an archived title', async () => {
    const archived = await StoreTitle.findOne({ where: { accountId, storeId: 'rev-archived' } })
    const r = await request(app).post('/api/v2/stores/titles/download').set(member.auth).send({ ids: [archived!.get('id')] })
    expect(r.body.queued).toEqual([])
  })
})

describe('Audible', () => {
  let accountId = ''

  it('links an account through the browser sign-in and a pasted address', async () => {
    const regions = await request(app).get('/api/v2/stores/types/builtin.audible/regions').set(admin.auth)
    expect(regions.body.regions.map((r: { code: string }) => r.code)).toEqual(expect.arrayContaining(['us', 'uk', 'de']))
    const begin = await request(app).post('/api/v2/stores/accounts').set(admin.auth).send({ pluginId: 'builtin.audible', region: 'uk' })
    expect(begin.body.step.kind).toBe('external-url')
    const signIn = new URL(begin.body.step.url)
    expect(signIn.searchParams.get('openid.oa2.code_challenge_method')).toBe('S256')
    expect(signIn.searchParams.get('marketPlaceId')).toBe('A2I9A3Q2GNFNGQ')
    accountId = begin.body.account.id
    const wrong = await request(app).post(`/api/v2/stores/accounts/${accountId}/link`).set(admin.auth).send({ pastedUrl: 'https://www.amazon.co.uk/ap/signin' })
    expect(wrong.status).toBe(400)
    const done = await request(app)
      .post(`/api/v2/stores/accounts/${accountId}/link`)
      .set(admin.auth)
      .send({ pastedUrl: 'https://www.amazon.co.uk/ap/maplanding?openid.oa2.authorization_code=GOODCODE' })
    expect(done.body.step.kind).toBe('done')
    expect(done.body.account).toMatchObject({ status: 'linked', name: 'Test Listener', region: 'uk' })
    // The PKCE verifier sent at registration matches the challenge in the sign-in address.
    expect(createHash('sha256').update(audibleState.verifier).digest('base64url')).toBe(signIn.searchParams.get('openid.oa2.code_challenge'))
  })

  it('syncs the library with signed requests and matches an existing book', async () => {
    // The ebook is already in the library: the audiobook joins the same work.
    const work = await addWork(sequelize, { title: 'The Glass Orchard', contributors: [{ name: 'Mira Vale', role: 'author' }], editions: [{ format: 'ebook' }] })
    await queue.drain()
    expect(audibleState.badSignatures).toBe(0)
    const titles = (await request(app).get(`/api/v2/stores/titles?accountId=${accountId}`).set(admin.auth)).body.titles
    expect(titles.map((t: { title: string }) => t.title).sort()).toEqual(['Plus Catalogue Title', 'Second Wind', 'The Glass Orchard'])
    const orchard = titles.find((t: { title: string }) => t.title === 'The Glass Orchard')
    expect(orchard.workId).toBe(work.get('id'))
    expect(titles.find((t: { title: string }) => t.title === 'Plus Catalogue Title').status).toBe('unavailable')
  })

  it.skipIf(!hasFfmpeg)('downloads an audiobook, unlocks it and files an M4B with the store’s chapters', async () => {
    const orchard = await StoreTitle.findOne({ where: { accountId, storeId: 'B0TESTBOOK' } })
    await request(app).post('/api/v2/stores/titles/download').set(admin.auth).send({ ids: [orchard!.get('id')] })
    await queue.drain()
    await orchard!.reload()
    expect(orchard!.get('error')).toBeNull()
    expect(orchard!.get('status')).toBe('imported')
    const file = await File.findOne({ where: { holdingId: orchard!.get('localHoldingId') } })
    const out = String(file!.get('path'))
    expect(out.startsWith(audio)).toBe(true)
    expect(out.endsWith('.m4b')).toBe(true)
    expect(existsSync(out)).toBe(true)
    const chapters = spawnSync('ffprobe', ['-v', 'error', '-show_chapters', '-of', 'json', out]).stdout.toString()
    expect(JSON.parse(chapters).chapters.map((c: { tags: { title: string } }) => c.tags.title)).toEqual(['Opening Credits', 'Chapter One'])
    expect((file!.get('chapters') as unknown[]).length).toBe(2)
  })

  it('pauses the account for a day when the store throttles downloads', async () => {
    audibleState.throttle.add('B0THROTTLE')
    const t = await StoreTitle.findOne({ where: { accountId, storeId: 'B0THROTTLE' } })
    await request(app).post('/api/v2/stores/titles/download').set(admin.auth).send({ ids: [t!.get('id')] })
    await queue.drain()
    await t!.reload()
    expect(t!.get('status')).toBe('queued')
    expect(t!.get('errorKind')).toBe('throttled')
    const acct = (await request(app).get('/api/v2/stores/accounts').set(admin.auth)).body.accounts.find((a: { id: string }) => a.id === accountId)
    expect(new Date(acct.pausedUntil).getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000)
  })

  it('runs the self-check and unlinks, removing the device at the store', async () => {
    const check = await request(app).post(`/api/v2/stores/accounts/${accountId}/check`).set(admin.auth)
    expect(check.body.checks.every((c: { ok: boolean }) => c.ok)).toBe(true)
    const gone = await request(app).delete(`/api/v2/stores/accounts/${accountId}`).set(admin.auth)
    expect(gone.body.warning).toBeNull()
    expect(audibleState.deregistered).toBe(1)
    expect(await StoreTitle.count({ where: { accountId } })).toBe(0)
  })
})

describe('held elsewhere', () => {
  it('notes a copy owned in a store nothing is imported from', async () => {
    const work = await addWork(sequelize, { title: 'Paper Boats', contributors: [{ name: 'Lee Park', role: 'author' }] })
    const r = await request(app).post('/api/v2/stores/elsewhere').set(member.auth).send({ workId: work.get('id'), store: 'kindle' })
    expect(r.status).toBe(201)
    const again = await request(app).post('/api/v2/stores/elsewhere').set(member.auth).send({ workId: work.get('id'), store: 'kindle' })
    expect(again.body.holdingId).toBe(r.body.holdingId)
    expect((await request(app).post('/api/v2/stores/elsewhere').set(member.auth).send({ workId: work.get('id'), store: 'audible' })).status).toBe(400)
    expect((await request(app).delete(`/api/v2/stores/elsewhere/${r.body.holdingId}`).set(member.auth)).status).toBe(204)
  })
})
