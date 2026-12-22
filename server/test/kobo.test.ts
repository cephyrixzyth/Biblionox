import { mkdtempSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { hashPassword, issueToken, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addWork } from '../src/library/catalog.js'
import { latestProgress, recordProgress } from '../src/library/progress.js'
import { Edition, File, Holding, initModels, KoboReadingState, Library, ReadingSession, User, Work } from '../src/model/index.js'
import { makeEpub } from './helpers/epub.js'

const sequelize = createSequelize()
initModels(sequelize)
const app = createApp(sequelize)
const dir = mkdtempSync(path.join(tmpdir(), 'kobo-'))
process.env.CACHE_DIR = path.join(dir, 'cache')
let userId = ''
let userToken = ''
let libraryId = ''
let store: Server
const storeCalls: { method: string; url: string; token?: string }[] = []

const ids: Record<string, string> = {}

async function book(title: string) {
  const p = path.join(dir, `${title}.epub`)
  writeFileSync(p, makeEpub(title, ['First line here. Second line there!']))
  await addWork(sequelize, {
    title,
    contributors: [{ name: 'Ada Example', role: 'author' }],
    series: [{ name: 'Harbor Cycle', position: '3' }],
    editions: [{ format: 'ebook', publisher: 'Test Press', holdings: [{ kind: 'local', libraryId, files: [{ path: p }] }] }]
  })
  const f = await File.findOne({ where: { path: p } })
  ids[title] = f!.get('holdingId') as string
  return p
}

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  store = createServer((req, res) => {
    storeCalls.push({ method: req.method!, url: req.url!, token: req.headers['x-kobo-synctoken'] as string | undefined })
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/initialization') return void res.end(JSON.stringify({ Resources: { library_sync: 'store-sync', store_only: 'kept' } }))
    if (req.url === '/v1/library/sync') {
      res.setHeader('x-kobo-synctoken', 'store-token-2')
      return void res.end(JSON.stringify([{ NewEntitlement: { BookEntitlement: { Id: 'store-book' } } }]))
    }
    if (req.url === '/v1/auth/device') return void res.end(JSON.stringify({ AccessToken: 'from-store' }))
    res.end(JSON.stringify({ proxied: req.url }))
  })
  await new Promise<void>((resolve) => store.listen(0, '127.0.0.1', resolve))
  process.env.KOBO_STORE_URL = `http://127.0.0.1:${(store.address() as AddressInfo).port}`
  const user = await User.create({ username: 'reader', passwordHash: await hashPassword('reader password'), role: 'user' })
  userId = user.get('id') as string
  userToken = await issueToken(userId)
  libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [dir] })).get('id') as string
  await book('Quiet Harbor')
  await book('Lantern Street')
})
afterAll(async () => {
  store.close()
  await sequelize.close()
})

async function newKobo(settings: Record<string, unknown> = {}) {
  const res = await request(app).post('/api/v2/devices').set('Authorization', `Bearer ${userToken}`).send({ kind: 'kobo', name: 'Kobo Libra', settings })
  expect(res.status).toBe(201)
  return new URL(res.body.setup.apiEndpoint).pathname
}

describe('Kobo sync', () => {
  let base = ''
  let syncToken = ''

  it('initializes with our sync and image URLs on top of the store resources', async () => {
    base = await newKobo()
    expect((await request(app).get('/kobo/wrong-token/v1/initialization')).status).toBe(401)
    const res = await request(app).get(`${base}/v1/initialization`)
    expect(res.status).toBe(200)
    expect(res.headers['x-kobo-apitoken']).toBe('e30=')
    expect(res.body.Resources.store_only).toBe('kept')
    expect(res.body.Resources.library_sync).toMatch(new RegExp(`${base}/v1/library/sync$`))
    expect(res.body.Resources.image_url_quality_template).toContain(`${base}/{ImageId}/{Width}/{Height}/{Quality}/{IsGreyscale}/image.jpg`)
  })

  it('sends every book on the first sync, then the store purchases', async () => {
    const res = await request(app).get(`${base}/v1/library/sync`)
    expect(res.status).toBe(200)
    const entries = res.body as Record<string, { BookEntitlement: { Id: string }; BookMetadata?: Record<string, unknown> }>[]
    const ours = entries.filter((e) => e.NewEntitlement?.BookMetadata).map((e) => e.NewEntitlement)
    expect(ours.map((e) => e.BookMetadata!.Title).sort()).toEqual(['Lantern Street', 'Quiet Harbor'])
    const quiet = ours.find((e) => e.BookMetadata!.Title === 'Quiet Harbor')!
    expect(quiet.BookEntitlement.Id).toBe(ids['Quiet Harbor'])
    expect(quiet.BookMetadata).toMatchObject({ Contributors: ['Ada Example'], Publisher: { Name: 'Test Press' }, Series: { Name: 'Harbor Cycle', Number: '3', NumberFloat: 3 } })
    expect((quiet.BookMetadata!.DownloadUrls as { Format: string }[]).map((d) => d.Format)).toEqual(['KEPUB', 'EPUB3'])
    expect(entries.some((e) => e.NewEntitlement?.BookEntitlement.Id === 'store-book')).toBe(true)
    syncToken = res.headers['x-kobo-synctoken']
    expect(JSON.parse(Buffer.from(syncToken, 'base64').toString()).store).toBe('store-token-2')
    expect(res.headers['x-kobo-sync']).toBeUndefined()
  })

  it('sends nothing new on the next sync, and passes the store its own token', async () => {
    storeCalls.length = 0
    const res = await request(app).get(`${base}/v1/library/sync`).set('x-kobo-synctoken', syncToken)
    expect(res.body.filter((e: Record<string, unknown>) => !JSON.stringify(e).includes('store-book'))).toEqual([])
    expect(storeCalls.find((c) => c.url === '/v1/library/sync')?.token).toBe('store-token-2')
    syncToken = res.headers['x-kobo-synctoken']
  })

  it('downloads a KEPUB with sentence spans, and the cover', async () => {
    const res = await request(app).get(`${base}/download/${ids['Quiet Harbor']}/kepub`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = []
      r.on('data', (c: Buffer) => chunks.push(c))
      r.on('end', () => cb(null, Buffer.concat(chunks)))
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-disposition']).toContain('Quiet Harbor.kepub.epub')
    const files = unzipSync(new Uint8Array(res.body as Buffer))
    expect(Object.keys(files)[0]).toBe('mimetype')
    const chapter = strFromU8(files['OEBPS/text/c0.xhtml'])
    expect(chapter).toContain('<div id="book-columns"><div id="book-inner">')
    expect(chapter).toContain('<span class="koboSpan" id="kobo.2.1">First line here. </span><span class="koboSpan" id="kobo.2.2">Second line there!</span>')
    expect(strFromU8(files['OEBPS/nav.xhtml'])).not.toContain('koboSpan')
    const cover = await request(app).get(`${base}/${ids['Quiet Harbor']}/300/400/false/image.jpg`)
    expect(cover.status).toBe(200)
    expect(cover.headers['content-type']).toBe('image/png')
  })

  it('keeps the Kobo reading state and shares it with other readers', async () => {
    const id = ids['Quiet Harbor']
    const put = await request(app)
      .put(`${base}/v1/library/${id}/state`)
      .set('Content-Type', 'application/json')
      .send({
        ReadingStates: [
          {
            EntitlementId: id,
            CurrentBookmark: { ProgressPercent: 37, ContentSourceProgressPercent: 50, Location: { Value: 'kobo.2.1', Type: 'KoboSpan', Source: 'OEBPS/text/c0.xhtml' } },
            Statistics: { SpentReadingMinutes: 12, RemainingTimeMinutes: 30 },
            StatusInfo: { Status: 'Reading' }
          }
        ]
      })
    expect(put.status).toBe(200)
    expect(put.body.UpdateResults[0]).toMatchObject({ EntitlementId: id, CurrentBookmarkResult: { Result: 'Success' }, StatusInfoResult: { Result: 'Success' } })
    const get = await request(app).get(`${base}/v1/library/${id}/state`)
    expect(get.body[0]).toMatchObject({
      EntitlementId: id,
      StatusInfo: { Status: 'Reading', TimesStartedReading: 1 },
      CurrentBookmark: { ProgressPercent: 37, Location: { Value: 'kobo.2.1', Type: 'KoboSpan' } },
      Statistics: { SpentReadingMinutes: 12 }
    })
    const latest = await latestProgress(userId, id)
    expect(latest?.get('fraction')).toBeCloseTo(0.37)
    expect(latest?.get('device')).toBe('Kobo Libra')

    // The Kobo's own count of reading minutes goes into the stats, but never more than the time
    // since its last sync, so a first sync's total from earlier days isn't put on today.
    const sequelize = KoboReadingState.sequelize!
    const q = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
    await sequelize.query(`UPDATE ${q('kobo_reading_states')} SET ${q('updatedAt')} = :at WHERE ${q('userId')} = :userId AND ${q('holdingId')} = :id`, {
      replacements: { at: new Date(Date.now() - 30 * 60_000), userId, id }
    })
    await request(app)
      .put(`${base}/v1/library/${id}/state`)
      .send({ ReadingStates: [{ EntitlementId: id, CurrentBookmark: { ProgressPercent: 37 }, Statistics: { SpentReadingMinutes: 32 } }] })
      .expect(200)
    const sitting = await ReadingSession.findOne({ where: { userId, holdingId: id }, order: [['endedAt', 'DESC']] })
    expect(sitting!.get('seconds')).toBe(20 * 60)
  })

  it("syncs one Kobo's position to a second Kobo, and positions from other readers", async () => {
    const second = await newKobo()
    const first = await request(app).get(`${second}/v1/library/sync`)
    const quiet = first.body.find((e: Record<string, { BookEntitlement: { Id: string } }>) => e.NewEntitlement?.BookEntitlement.Id === ids['Quiet Harbor'])
    expect(quiet.NewEntitlement.ReadingState.CurrentBookmark.ProgressPercent).toBe(37)
    const token = first.headers['x-kobo-synctoken']

    await new Promise((r) => setTimeout(r, 20))
    await recordProgress({ userId, holdingId: ids['Lantern Street'], fraction: 0.6, device: 'Web', locator: 'epubcfi(/6/4)' })
    const next = await request(app).get(`${second}/v1/library/sync`).set('x-kobo-synctoken', token)
    const changed = next.body.find((e: Record<string, { ReadingState: { EntitlementId: string } }>) => e.ChangedReadingState?.ReadingState.EntitlementId === ids['Lantern Street'])
    expect(changed.ChangedReadingState.ReadingState).toMatchObject({ StatusInfo: { Status: 'Reading' }, CurrentBookmark: { ProgressPercent: 60 } })
    expect(changed.ChangedReadingState.ReadingState.CurrentBookmark.Location).toBeUndefined()
  })

  it('archives a book removed on the Kobo, and removes books that leave the library', async () => {
    const lantern = ids['Lantern Street']
    expect((await request(app).delete(`${base}/v1/library/${lantern}`)).status).toBe(204)
    const p = await book('Brass Horizon')
    const res = await request(app).get(`${base}/v1/library/sync`).set('x-kobo-synctoken', syncToken)
    const titles = res.body.filter((e: Record<string, unknown>) => e.NewEntitlement).map((e: { NewEntitlement: { BookMetadata?: { Title: string } } }) => e.NewEntitlement.BookMetadata?.Title)
    expect(titles).toContain('Brass Horizon')
    expect(titles).not.toContain('Lantern Street')
    syncToken = res.headers['x-kobo-synctoken']

    await Holding.destroy({ where: { id: ids['Brass Horizon'] } })
    unlinkSync(p)
    const gone = await request(app).get(`${base}/v1/library/sync`).set('x-kobo-synctoken', syncToken)
    const removed = gone.body.find((e: Record<string, { BookEntitlement: { Id: string; IsRemoved: boolean } }>) => e.ChangedEntitlement?.BookEntitlement.Id === ids['Brass Horizon'])
    expect(removed.ChangedEntitlement.BookEntitlement.IsRemoved).toBe(true)
  })

  it('passes store requests through, and works without the store', async () => {
    const posted = await request(app).post(`${base}/v1/analytics/event`).set('Content-Type', 'application/json').send({ Events: [] })
    expect(posted.body).toEqual({ proxied: '/v1/analytics/event' })
    const got = await request(app).get(`${base}/v1/user/profile`)
    expect(got.status).toBe(307)
    expect(got.headers.location).toBe(`${process.env.KOBO_STORE_URL}/v1/user/profile`)
    expect((await request(app).post(`${base}/v1/auth/device`).send({ UserKey: 'k' })).body.AccessToken).toBe('from-store')

    const offline = await newKobo({ storeProxy: false })
    storeCalls.length = 0
    const init = await request(app).get(`${offline}/v1/initialization`)
    expect(init.body.Resources.library_sync).toContain(`${offline}/v1/library/sync`)
    expect(init.body.Resources.store_only).toBeUndefined()
    expect((await request(app).post(`${offline}/v1/auth/device`).send({ UserKey: 'k' })).body).toMatchObject({ TokenType: 'Bearer', UserKey: 'k' })
    expect((await request(app).get(`${offline}/v1/user/profile`)).body).toEqual({})
    const sync = await request(app).get(`${offline}/v1/library/sync`)
    expect(sync.body.some((e: Record<string, unknown>) => JSON.stringify(e).includes('store-book'))).toBe(false)
    expect(storeCalls).toEqual([])
  })

  it('reads a batch of books together, not one query per book', async () => {
    const count = async () => {
      const kobo = await newKobo({ storeProxy: false })
      let queries = 0
      sequelize.options.logging = () => void queries++
      try {
        await request(app).get(`${kobo}/v1/library/sync`).expect(200)
      } finally {
        sequelize.options.logging = false
      }
      return queries
    }
    const before = await count()
    await book('Third Lantern')
    await book('Fourth Lantern')
    expect(await count()).toBe(before)
    for (const title of ['Third Lantern', 'Fourth Lantern']) await Holding.destroy({ where: { id: ids[title] } })
  })

  it('pages large libraries', async () => {
    for (let i = 0; i < 101; i++) await book(`Filler ${String(i).padStart(3, '0')}`)
    const kobo = await newKobo({ storeProxy: false })
    const first = await request(app).get(`${kobo}/v1/library/sync`)
    expect(first.headers['x-kobo-sync']).toBe('continue')
    expect(first.body.length).toBe(100)
    const second = await request(app).get(`${kobo}/v1/library/sync`).set('x-kobo-synctoken', first.headers['x-kobo-synctoken'])
    expect(second.body.length).toBe(3)
    // After the last batch the Kobo is asked back once more, for anything that changed meanwhile.
    expect(second.headers['x-kobo-sync']).toBe('continue')
    const last = await request(app).get(`${kobo}/v1/library/sync`).set('x-kobo-synctoken', second.headers['x-kobo-synctoken'])
    expect(last.headers['x-kobo-sync']).toBeUndefined()
    expect(last.body).toEqual([])
    // Every book went across once, none twice.
    const sent = [...first.body, ...second.body].map((e: { NewEntitlement: { BookEntitlement: { Id: string } } }) => e.NewEntitlement.BookEntitlement.Id)
    expect(new Set(sent).size).toBe(103)

    // A book whose details change later is sent again as a change, and only that book.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const edition = await Edition.findOne({ include: [{ model: Holding, as: 'holdings', where: { id: ids['Filler 050'] } }] })
    await Work.update({ description: 'Now with a description' }, { where: { id: edition!.get('workId') as string } })
    const third = await request(app).get(`${kobo}/v1/library/sync`).set('x-kobo-synctoken', last.headers['x-kobo-synctoken'])
    expect(third.body.map((e: Record<string, unknown>) => Object.keys(e)[0])).toEqual(['ChangedEntitlement'])
    expect(third.body[0].ChangedEntitlement.BookMetadata.Description).toBe('Now with a description')
    const fourth = await request(app).get(`${kobo}/v1/library/sync`).set('x-kobo-synctoken', third.headers['x-kobo-synctoken'])
    expect(fourth.body).toEqual([])

    // Once the library has been quiet for a moment, a sync that sent everything remembers that,
    // and the next one doesn't go through the library again. A later change is still picked up.
    const seen = (res: { headers: Record<string, string> }) => JSON.parse(Buffer.from(res.headers['x-kobo-synctoken'], 'base64').toString()).seen
    await new Promise((resolve) => setTimeout(resolve, 3200))
    const quiet = await request(app).get(`${kobo}/v1/library/sync`).set('x-kobo-synctoken', fourth.headers['x-kobo-synctoken'])
    expect(seen(quiet)).toBeTruthy()
    let queries: string[] = []
    sequelize.options.logging = (sql: string) => void queries.push(sql)
    const again = await request(app).get(`${kobo}/v1/library/sync`).set('x-kobo-synctoken', quiet.headers['x-kobo-synctoken'])
    sequelize.options.logging = false
    expect(again.body).toEqual([])
    expect(seen(again)).toBe(seen(quiet))
    expect(queries.some((sql) => sql.includes('kobo_synced_books'))).toBe(false)
    queries = []
    await Work.update({ description: 'Changed once more' }, { where: { id: edition!.get('workId') as string } })
    const fifth = await request(app).get(`${kobo}/v1/library/sync`).set('x-kobo-synctoken', again.headers['x-kobo-synctoken'])
    expect(fifth.body.length).toBe(1)
    expect(fifth.body[0].ChangedEntitlement.BookMetadata.Description).toBe('Changed once more')
  }, 30_000)
})
