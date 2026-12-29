import { trendingItem } from '../src/plugins/builtin/open-library-trending.js'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { zipSync } from 'fflate'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DiscoveryItem, DiscoveryQuery } from '@biblionox/sdk'
import { createApp } from '../src/app.js'
import { hashPassword, issueToken, resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { addFreeBook } from '../src/discovery/add.js'
import { mergeLayout, seededShuffle } from '../src/discovery/home.js'
import { dealOf, DiscoveryService, normTitle, shortLang } from '../src/discovery/service.js'
import { addWork } from '../src/library/catalog.js'
import { recordProgress } from '../src/library/progress.js'
import { Edition, File, Holding, initModels, Library, PluginRecord, User, Work, WorkUserState } from '../src/model/index.js'
import type { PluginHost } from '../src/plugins/host.js'
import { parseFeed, pricesIn } from '../src/plugins/builtin/discovery-util.js'
import { toItem as gutenbergItem } from '../src/plugins/builtin/gutenberg.js'
import { toItem as standardItem } from '../src/plugins/builtin/standard-ebooks.js'
import { toItem as librivoxItem } from '../src/plugins/builtin/librivox.js'
import { chartItem, searchItem } from '../src/plugins/builtin/apple-books.js'
import { toItem as ebayItem } from '../src/plugins/builtin/ebay.js'
import { feedUrls, toItem as feedItem } from '../src/plugins/builtin/deal-feeds.js'
import { dealItem } from '../src/plugins/builtin/google-books.js'

const sequelize = createSequelize()
initModels(sequelize)

/** A stand-in plugin host whose plugins answer from these lists. */
const offers: Record<string, DiscoveryItem[]> = { 'test.deals': [], 'test.free': [] }
const calls: DiscoveryQuery[] = []
const host = {
  async providers() {
    return Object.keys(offers)
  },
  async invoke(id: string, _point: string, _method: string, args: unknown[]) {
    calls.push(args[0] as DiscoveryQuery)
    return offers[id]
  }
} as unknown as PluginHost
const cacheRoot = mkdtempSync(path.join(os.tmpdir(), 'bnx-discovery-'))
const discovery = new DiscoveryService(host, path.join(cacheRoot, 'cache'))
const app = createApp(sequelize, { discovery })

let admin = ''
let reader = ''
let kid = ''
let readerId = ''
const ids: Record<string, string> = {}
let libraryId = ''
const libFolder = path.join(cacheRoot, 'library')

const get = (url: string, token = reader) => request(app).get(url).set('Authorization', `Bearer ${token}`)
const titles = (row: { works: { title: string }[] } | undefined) => (row?.works ?? []).map((w) => w.title)

async function holdingOf(title: string) {
  const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: ids[title] } }] })
  return h!.get('id') as string
}

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
  const lib = await Library.create({ name: 'Books', type: 'books', folders: [libFolder] })
  libraryId = lib.get('id') as string
  const book = async (title: string, extra: object = {}, format: 'ebook' | 'audiobook' = 'ebook', durationSec?: number) => {
    const w = await addWork(sequelize, {
      title,
      ...extra,
      editions: [{ format, durationSec, holdings: [{ kind: 'local', libraryId, files: [{ path: `/books/${title}.${format === 'ebook' ? 'epub' : 'm4b'}` }] }] }]
    })
    ids[title] = (w as Work).get('id') as string
  }
  const ada = { contributors: [{ name: 'Ada Example', role: 'author' }] }
  await book('Orbit Notes', { ...ada, series: [{ name: 'Orbits', position: '1' }] })
  await book('Orbit Returns', { ...ada, series: [{ name: 'Orbits', position: '2' }] })
  await book('Orbit Ends', { ...ada, series: [{ name: 'Orbits', position: '3' }] })
  await book('Ada Elsewhere', ada)
  await book('Harbor Signal', { contributors: [{ name: 'Sam Reader', role: 'author' }] }, 'audiobook', 3 * 3600)
  await book('Long Voyage', { contributors: [{ name: 'Sam Reader', role: 'author' }] }, 'audiobook', 20 * 3600)
  await book('Quiet Fields', { contributors: [{ name: 'Jane Austen', role: 'author' }] })

  const a = await User.create({ username: 'admin', passwordHash: await hashPassword('reading is fun'), role: 'admin' })
  admin = await issueToken(a.get('id') as string)
  const u = await User.create({ username: 'reader', passwordHash: await hashPassword('reading is fun'), role: 'user' })
  readerId = u.get('id') as string
  reader = await issueToken(readerId)
  const k = await User.create({ username: 'kid', passwordHash: await hashPassword('reading is fun'), role: 'user', maxAgeRating: 10 })
  kid = await issueToken(k.get('id') as string)

  // Finished the first Orbits book; wants Quiet Fields.
  await recordProgress({ userId: readerId, holdingId: await holdingOf('Orbit Notes'), fraction: 1, finished: true })
  await WorkUserState.create({ userId: readerId, workId: ids['Quiet Fields'], status: 'want' })

  for (const id of Object.keys(offers)) {
    await PluginRecord.create({
      id,
      version: '1.0.0',
      origin: 'builtin',
      manifest: { id, name: id === 'test.deals' ? 'Test Shop' : 'Test Free', version: '1.0.0', sdk: 1, provides: ['discovery'], permissions: [], discoveryShelves: id === 'test.deals' ? ['deals-digital'] : ['free'] },
      grantedPermissions: [],
      enabled: true
    })
  }
})
afterAll(async () => {
  await sequelize.close()
  rmSync(cacheRoot, { recursive: true, force: true })
})

describe('home rows', () => {
  it('builds rows from the library', async () => {
    const res = await get('/api/v2/home')
    expect(res.status).toBe(200)
    const row = (id: string) => (res.body.rows as { id: string; works: { title: string }[] }[]).find((r) => r.id === id)
    expect(titles(row('up-next'))).toEqual(['Orbit Returns'])
    expect(titles(row('want'))).toEqual(['Quiet Fields'])
    expect(titles(row('more-by-authors')).sort()).toEqual(['Ada Elsewhere', 'Orbit Ends', 'Orbit Returns'])
    expect(titles(row('quick-listens'))).toEqual(['Harbor Signal'])
    expect(titles(row('finished'))).toEqual(['Orbit Notes'])
    expect(titles(row('rediscover'))).not.toContain('Orbit Notes')
    expect(row('continue')).toBeUndefined()
    expect(res.body.layout.order[0]).toBe('continue')
  })

  it('moves up a series as books are finished', async () => {
    await recordProgress({ userId: readerId, holdingId: await holdingOf('Orbit Returns'), fraction: 0.3 })
    let res = await get('/api/v2/home')
    let row = (res.body.rows as { id: string; works: { title: string }[] }[]).find((r) => r.id === 'up-next')
    // Reading the next one now: it shows under Continue, not Up next.
    expect(row).toBeUndefined()
    await recordProgress({ userId: readerId, holdingId: await holdingOf('Orbit Returns'), fraction: 1, finished: true })
    res = await get('/api/v2/home')
    row = (res.body.rows as { id: string; works: { title: string }[] }[]).find((r) => r.id === 'up-next')
    expect(titles(row)).toEqual(['Orbit Ends'])
  })

  it('saves which rows show and in what order', async () => {
    const current = (await get('/api/v2/me/home')).body.order as string[]
    const order = ['want', 'recent', 'nonsense', ...current.filter((id) => id !== 'want' && id !== 'recent')]
    const put = await request(app).put('/api/v2/me/home').set('Authorization', `Bearer ${reader}`).send({ order, hidden: ['recent', 'deals-print'] })
    expect(put.status).toBe(200)
    expect(put.body.order.slice(0, 2)).toEqual(['want', 'recent'])
    expect(put.body.order).not.toContain('nonsense')
    expect(put.body.order).toContain('free')
    expect(put.body.hidden.sort()).toEqual(['deals-print', 'recent'])
    const res = await get('/api/v2/home')
    expect(res.body.rows[0].id).toBe('want')
    expect(res.body.rows.map((r: { id: string }) => r.id)).not.toContain('recent')
  })

  it('adds new rows and shelves to an old layout', () => {
    const l = mergeLayout({ order: ['recent', 'continue'], hidden: [] }, ['11111111-1111-4111-8111-111111111111'])
    expect(l.order[0]).toBe('recent')
    expect(l.order.indexOf('up-next')).toBe(l.order.indexOf('continue') + 1)
    expect(l.order).toContain('deals-digital')
    expect(l.order.at(-1)).toBe('shelf:11111111-1111-4111-8111-111111111111')
    expect(l.hidden).toEqual(['shelf:11111111-1111-4111-8111-111111111111'])
  })

  it('shuffles the same way for the same day', () => {
    const list = Array.from({ length: 20 }, (_, i) => i)
    expect(seededShuffle(list, 5)).toEqual(seededShuffle(list, 5))
    expect(seededShuffle(list, 5)).not.toEqual(list)
    expect(seededShuffle(list, 5).slice().sort((a, b) => a - b)).toEqual(list)
  })
})

describe('deals and free books', () => {
  it('shows deals by list price, skips small ones and books already owned', async () => {
    offers['test.deals'] = [
      { id: 'a', title: 'Big Sale Book', authors: ['Kim Writer'], format: 'ebook', url: 'https://shop.example/a', store: 'Shop', price: { amount: 1.99, currency: 'USD' }, listPrice: { amount: 9.99, currency: 'USD' } },
      { id: 'b', title: 'Small Sale Book', authors: ['Kim Writer'], format: 'ebook', url: 'https://shop.example/b', store: 'Shop', price: { amount: 8.99, currency: 'USD' }, listPrice: { amount: 9.99, currency: 'USD' } },
      { id: 'c', title: 'Quiet Fields', authors: ['Jane Austen'], format: 'ebook', url: 'https://shop.example/c', store: 'Shop', price: { amount: 0.99, currency: 'USD' }, listPrice: { amount: 5, currency: 'USD' } },
      { id: 'd', title: 'Watched Book', authors: ['Kim Writer'], format: 'ebook', url: 'https://shop.example/d', store: 'Shop', price: { amount: 10, currency: 'USD' } }
    ]
    const res = await get('/api/v2/discover/deals-digital')
    expect(res.status).toBe(200)
    expect(res.body.items.map((i: { title: string }) => i.title)).toEqual(['Big Sale Book'])
    expect(res.body.items[0].discountPercent).toBe(80)
    expect(res.body.items[0].key).toBe('test.deals:a')
    // The plugin was told the library's authors and languages.
    expect(calls.at(-1)?.authors).toContain('Ada Example')
    expect(calls.at(-1)?.country).toBe('US')
  })

  it('spots a price drop from the price history', async () => {
    offers['test.deals'] = [{ id: 'd', title: 'Watched Book', authors: ['Kim Writer'], format: 'ebook', url: 'https://shop.example/d', store: 'Shop', price: { amount: 2, currency: 'USD' } }]
    await discovery.fetch('test.deals', 'deals-digital', true)
    const res = await get('/api/v2/discover/deals-digital')
    const item = res.body.items.find((i: { title: string }) => i.title === 'Watched Book')
    expect(item.discountPercent).toBe(80)
    expect(item.wasPrice).toEqual({ amount: 10, currency: 'USD' })
  })

  it('marks free books already in the library and hides shops from people with an age limit', async () => {
    offers['test.free'] = [
      { id: '1', title: 'Quiet Fields', authors: ['Austen, Jane'], format: 'ebook', url: 'https://free.example/1', store: 'Free', price: { amount: 0, currency: 'USD' } },
      { id: '2', title: 'New Classic', authors: ['Old Author'], format: 'ebook', url: 'https://free.example/2', store: 'Free', download: { url: 'https://free.example/2.epub', type: 'epub' } }
    ]
    const res = await get('/api/v2/discover/free')
    expect(res.body.items.map((i: { title: string }) => i.title)).toEqual(['New Classic', 'Quiet Fields'])
    expect(res.body.items[1].ownedWorkId).toBe(ids['Quiet Fields'])
    const k = await get('/api/v2/discover/free', kid)
    expect(k.body.items).toEqual([])
    const home = await get('/api/v2/home', kid)
    expect(home.body.discovery.enabled).toBe(false)
  })

  it('keeps a chart in its own order, prices or not, and marks what is here', async () => {
    await PluginRecord.update({ manifest: { id: 'test.free', name: 'Test Free', version: '1.0.0', sdk: 1, provides: ['discovery'], permissions: [], discoveryShelves: ['free', 'popular'] } }, { where: { id: 'test.free' } })
    const before = offers['test.free']
    offers['test.free'] = ['Quiet Fields', 'Top Seller', 'Second Seller'].map((title, i) => ({ id: `p${i}`, title, authors: i ? ['Kim Writer'] : ['Jane Austen'], format: 'ebook', url: `https://chart.example/${i}`, store: 'Chart', ...(i === 2 ? { price: { amount: 14.99, currency: 'USD' } } : {}) }))
    const res = await get('/api/v2/discover/popular')
    expect(res.body.items.map((i: { title: string }) => i.title)).toEqual(['Quiet Fields', 'Top Seller', 'Second Seller'])
    expect(res.body.items[0].ownedWorkId).toBe(ids['Quiet Fields'])
    expect(res.body.items[1].discountPercent).toBeNull()
    expect((await get('/api/v2/discover/popular', kid)).body.items).toEqual([])
    offers['test.free'] = before
  })

  it('reads what is trending, leaving out what has no page of its own', () => {
    expect(trendingItem({ key: '/works/OL82563W', title: 'A Book', author_name: ['One', 'Two'], cover_i: 7 })).toMatchObject({ id: 'OL82563W', url: 'https://openlibrary.org/works/OL82563W', coverUrl: 'https://covers.openlibrary.org/b/id/7-M.jpg' })
    expect(trendingItem({ key: '/works/OL1W', title: 'No cover', cover_i: -1 })).toMatchObject({ authors: [], coverUrl: undefined })
    expect(trendingItem({ key: 'javascript:alert(1)', title: 'x' })).toBeNull()
  })

  it('lets only admins add a free book, and files it into the library', async () => {
    expect((await request(app).post('/api/v2/discover/add').set('Authorization', `Bearer ${reader}`).send({ key: 'test.free:2' })).status).toBe(403)
    const epub = zipSync({ mimetype: new TextEncoder().encode('application/epub+zip') })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(epub, { status: 200 }))
    try {
      const item = discovery.find('test.free:2')!
      const result = await addFreeBook(sequelize, item, { libraryId })
      expect(result.files[0].startsWith(libFolder)).toBe(true)
      expect(readFileSync(result.files[0]).subarray(0, 2).toString()).toBe('PK')
      const work = await Work.findByPk(result.workId)
      expect(work?.get('title')).toBe('New Classic')
      expect(await File.count({ where: { holdingId: result.holdingId } })).toBe(1)
      expect(fetchSpy).toHaveBeenCalledWith('https://free.example/2.epub', expect.anything())
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('refuses a download that is not what it claims to be', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>nope</html>', { status: 200 }))
    try {
      await expect(addFreeBook(sequelize, discovery.find('test.free:2')!, { libraryId })).rejects.toThrow(/not an EPUB/)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('unpacks a free audiobook ZIP into an audiobook library', async () => {
    const folder = path.join(cacheRoot, 'audio')
    const audio = await Library.create({ name: 'Audio', type: 'audiobooks', folders: [folder] })
    const zip = zipSync({ 'book/02 two.mp3': new Uint8Array([2, 2]), 'book/01 one.mp3': new Uint8Array([1]), 'book/readme.txt': new Uint8Array([9]) })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(zip, { status: 200 }))
    try {
      const result = await addFreeBook(
        sequelize,
        { id: 'x', title: 'Read Aloud', authors: ['Some Voice'], format: 'audiobook', url: 'https://free.example/x', store: 'Free', download: { url: 'https://free.example/x.zip', type: 'zip-mp3' } },
        { libraryId: audio.get('id') as string }
      )
      expect(result.files.map((f) => path.basename(f))).toEqual(['01 one.mp3', '02 two.mp3'])
      expect(readdirSync(path.dirname(result.files[0])).sort()).toEqual(['01 one.mp3', '02 two.mp3'])
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('lets admins change the country and how big a deal must be', async () => {
    const res = await request(app).put('/api/v2/discover/settings').set('Authorization', `Bearer ${admin}`).send({ country: 'gb', minDiscount: 30 })
    expect(res.body).toMatchObject({ country: 'GB', minDiscount: 30, enabled: true })
    expect((await request(app).put('/api/v2/discover/settings').set('Authorization', `Bearer ${admin}`).send({ country: 'Britain' })).status).toBe(400)
    const s = await get('/api/v2/discover/settings', admin)
    expect(s.body.sources['deals-digital']).toEqual([{ id: 'test.deals', name: 'Test Shop' }])
  })
})

describe('deal maths and names', () => {
  it('works out discounts', () => {
    const base = { id: '1', title: 'T', authors: [], format: 'ebook' as const, url: 'https://x', store: 'S' }
    expect(dealOf({ ...base, price: { amount: 3, currency: 'USD' }, listPrice: { amount: 12, currency: 'USD' } })?.percent).toBe(75)
    expect(dealOf({ ...base, price: { amount: 0, currency: 'USD' } })?.percent).toBe(100)
    expect(dealOf({ ...base, price: { amount: 5, currency: 'USD' } }, { high: 5, currency: 'USD' })).toBeNull()
    expect(dealOf({ ...base, price: { amount: 5, currency: 'EUR' } }, { high: 10, currency: 'USD' })).toBeNull()
  })

  it('normalises titles and languages', () => {
    expect(normTitle('The Hobbit: or There and Back Again')).toBe('hobbit')
    expect(shortLang('eng')).toBe('en')
    expect(shortLang('en-US')).toBe('en')
    expect(shortLang('German')).toBe('de')
  })
})

describe('built-in discovery plugins', () => {
  it('reads Project Gutenberg books', () => {
    const item = gutenbergItem({ id: 1342, title: 'Pride and Prejudice', authors: [{ name: 'Austen, Jane' }], languages: ['en'], copyright: false, formats: { 'application/epub+zip': 'https://www.gutenberg.org/ebooks/1342.epub3.images', 'image/jpeg': 'https://www.gutenberg.org/cache/epub/1342/pg1342.cover.medium.jpg' } })
    expect(item).toMatchObject({ title: 'Pride and Prejudice', authors: ['Jane Austen'], download: { type: 'epub' } })
    expect(gutenbergItem({ id: 2, title: 'Still under copyright', copyright: true, formats: { 'application/epub+zip': 'https://x' } })).toBeNull()
  })

  it('reads the Standard Ebooks feed', () => {
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
      <entry><id>https://standardebooks.org/ebooks/jane-austen/emma</id><title>Emma</title><author><name>Jane Austen</name></author>
      <summary type="text">A matchmaker.</summary><media:thumbnail url="https://standardebooks.org/images/covers/emma.jpg" height="525" width="350"/>
      <link href="https://standardebooks.org/ebooks/jane-austen/emma" rel="alternate" type="application/xhtml+xml"/>
      <link href="https://standardebooks.org/ebooks/jane-austen/emma/downloads/emma.epub?source=feed" rel="enclosure" title="Recommended compatible epub" type="application/epub+zip" length="535329"/>
      <link href="https://standardebooks.org/ebooks/jane-austen/emma/downloads/emma_advanced.epub?source=feed" rel="enclosure" title="Advanced epub" type="application/epub+zip" length="625862"/></entry></feed>`
    const [entry] = parseFeed(xml)
    const item = standardItem(entry)!
    expect(item).toMatchObject({ title: 'Emma', authors: ['Jane Austen'], coverUrl: 'https://standardebooks.org/images/covers/emma.jpg' })
    expect(item.download).toEqual({ url: 'https://standardebooks.org/ebooks/jane-austen/emma/downloads/emma.epub?source=feed', type: 'epub', size: 535329 })
  })

  it('reads LibriVox, Apple Books, eBay and Google Books answers', () => {
    expect(librivoxItem({ id: '7', title: 'Tales ', language: 'English', url_librivox: 'https://librivox.org/tales/', url_zip_file: 'https://archive.org/tales.zip', authors: [{ first_name: 'Ann', last_name: 'Teller' }] })).toMatchObject({
      title: 'Tales',
      authors: ['Ann Teller'],
      language: 'en',
      format: 'audiobook',
      download: { type: 'zip-mp3' }
    })
    expect(chartItem({ id: '9', name: 'Free One', artistName: 'Writer', artworkUrl100: 'https://is1.example/x/100x150bb.png', contentAdvisoryRating: 'Explict' })).toMatchObject({
      coverUrl: 'https://is1.example/x/400x600bb.png',
      adult: true
    })
    expect(searchItem({ trackId: 5, trackName: 'Priced', artistName: 'W', price: 4.99, currency: 'USD', trackViewUrl: 'https://books.apple.com/x' })?.price).toEqual({ amount: 4.99, currency: 'USD' })
    expect(ebayItem({ itemId: 'v1|1', title: 'Hardcover', price: { value: '5.00', currency: 'USD' }, marketingPrice: { originalPrice: { value: '25.00', currency: 'USD' } }, itemWebUrl: 'https://www.ebay.com/itm/1' }, 'W')?.listPrice).toEqual({
      amount: 25,
      currency: 'USD'
    })
    expect(dealItem({ id: 'g', volumeInfo: { title: 'On Sale', authors: ['W'] }, saleInfo: { saleability: 'FOR_SALE', listPrice: { amount: 10, currencyCode: 'USD' }, retailPrice: { amount: 2, currencyCode: 'USD' } } })).toMatchObject({
      price: { amount: 2 },
      listPrice: { amount: 10 }
    })
    expect(dealItem({ id: 'g', saleInfo: { saleability: 'FOR_SALE', listPrice: { amount: 10 }, retailPrice: { amount: 10 } } })).toBeNull()
  })

  it('reads prices and authors from deal feed posts', () => {
    expect(pricesIn('Now $1.99 (was $14.99)')).toEqual([
      { amount: 1.99, currency: 'USD' },
      { amount: 14.99, currency: 'USD' }
    ])
    expect(pricesIn('£0.99 today')).toEqual([{ amount: 0.99, currency: 'GBP' }])
    expect(feedUrls('https://a.example/feed, ftp://no  https://b.example/rss')).toEqual(['https://a.example/feed', 'https://b.example/rss'])
    const rss = `<rss><channel><item><title>The Long Road by Pat Author - $2.99 (was $12.99)</title><link>https://deals.example/1</link><guid>1</guid><description>&lt;img src="https://deals.example/c.jpg"&gt; Kindle edition</description></item></channel></rss>`
    const item = feedItem(parseFeed(rss)[0], 'deals-digital', 'deals.example')!
    expect(item).toMatchObject({ title: 'The Long Road', authors: ['Pat Author'], price: { amount: 2.99 }, listPrice: { amount: 12.99 }, coverUrl: 'https://deals.example/c.jpg', format: 'ebook' })
    const print = feedItem(parseFeed(rss.replace('Kindle edition', 'Hardcover')).at(0)!, 'deals-print', 'deals.example')!
    expect(print.format).toBe('print')
  })
})
