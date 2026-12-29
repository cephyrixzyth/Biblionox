import { existsSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { XMLValidator } from 'fast-xml-parser'
import { strFromU8, unzipSync } from 'fflate'
import type { Sequelize } from 'sequelize'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { chapterBlocks, extractArticle } from '../src/articles/extract.js'
import { addressKey, defineArticleJobs, pageAddress } from '../src/articles/save.js'
import { saveUploadSettings } from '../src/housekeeping/uploads.js'
import { JobQueue } from '../src/jobs/queue.js'
import { Edition, File, Holding, Job, Library, Notification, Serial, SerialChapter, Work } from '../src/model/index.js'
import { forgetRobots, parseRobots } from '../src/net/robots.js'
import { feedsNamedIn, parseSerialFeed } from '../src/serials/feed.js'
import { defineSerialJobs, SERIAL_JOB } from '../src/serials/jobs.js'
import { checkSerial, isWhole, pace } from '../src/serials/service.js'
import { png } from './helpers/archives.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const words = (about: string, n = 60) => Array.from({ length: n }, (_, i) => `The ${about} was quiet on day ${i + 1}, and the keeper wrote it down in the long grey book.`).join(' ')
const article = (extra = '') => `<!DOCTYPE html><html lang="en-GB"><head><title>The Last Lamp | Harbour Post</title>
<meta property="og:site_name" content="Harbour Post"><meta name="author" content="Ada Marsh"><meta property="article:published_time" content="2024-03-09T08:00:00Z">
<meta property="og:image" content="/img/cover.png"><link rel="canonical" href="/stories/last-lamp">${extra}</head>
<body><nav><a href="/">Home</a> <a href="/about">About us</a></nav><article><h1>The Last Lamp</h1>
<p>${words('harbour', 10)}</p><p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/img/lamp.png" alt="A lamp"></p><h2>The keeper</h2><p>${words('lamp', 10)} See <a href="/more?a=1&amp;b=2">more</a>.</p>
<p>${words('sea', 10)}</p><script>alert(1)</script></article><aside>Buy our mugs</aside><footer>Cookies</footer></body></html>`

let robots: string | null = null
let chaptersOut = 2
let whole = true
const seen: string[] = []
const blog = (base: string, from: number, to: number) => {
  const items = []
  for (let n = to; n >= from; n--)
    items.push(`<item><title>Chapter ${n}: Tide &amp; Time</title><link>${base}/story/${n}</link><guid isPermaLink="false">story-${n}</guid><pubDate>${new Date(Date.UTC(2024, 0, n)).toUTCString()}</pubDate><dc:creator>Ada Marsh</dc:creator>
<description><![CDATA[Short words. [&#8230;]]]></description>${whole ? `<content:encoded><![CDATA[<p>${words(`tide ${n}`, 30)}</p><p><img src="/img/c${n}.png"/><img src="/count.png" width="1" height="1"/></p><p><a href="${base}/story/${n - 1}">Previous Chapter</a> | <a href="#">Next Chapter</a></p>]]></content:encoded>` : ''}</item>`)
  return `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Tidewater</title><link>${base}</link><description>A serial.</description><generator>https://wordpress.org/?v=6.5</generator>${items.join('')}</channel></rss>`
}

function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x')
  const base = `http://${req.headers.host}`
  seen.push(url.pathname + url.search)
  const send = (status: number, type: string, body: string | Uint8Array) => (res.writeHead(status, { 'Content-Type': type }), res.end(body))
  if (url.pathname === '/robots.txt') return void (robots === null ? send(404, 'text/plain', '') : send(200, 'text/plain', robots))
  if (url.pathname.startsWith('/img/')) return void send(200, 'image/png', png(4, 4))
  if (url.pathname === '/stories/last-lamp') return void send(200, 'text/html; charset=utf-8', article())
  if (url.pathname === '/empty') return void send(200, 'text/html', '<html><body><div id="app"></div></body></html>')
  if (url.pathname === '/file.pdf') return void send(200, 'application/pdf', '%PDF-')
  if (url.pathname === '/locked') return void send(403, 'text/html', 'no')
  if (url.pathname === '/story') return void send(200, 'text/html', '<html><head><link rel="alternate" type="application/rss+xml" href="/comments/feed"><link rel="alternate" type="application/rss+xml" href="/feed"></head><body>Tidewater</body></html>')
  if (url.pathname === '/feed') {
    // Two to a page, as WordPress would give older ones.
    const page = Number(url.searchParams.get('paged') ?? 1)
    const to = chaptersOut - (page - 1) * 2
    return void (to < 1 ? send(404, 'text/html', 'none') : send(200, 'application/rss+xml', blog(base, Math.max(1, to - 1), to)))
  }
  const story = /^\/story\/(\d+)$/.exec(url.pathname)
  if (story) return void send(200, 'text/html', `<html><head><title>Chapter ${story[1]}</title></head><body><div class="menu">Menu</div><article><p>${words(`page ${story[1]}`, 12)}</p><p>${words('gull', 12)}</p></article></body></html>`)
  send(404, 'text/html', 'gone')
}

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let queue: JobQueue
let site: Server
let base: string
let admin: Awaited<ReturnType<typeof userWithToken>>
let member: Awaited<ReturnType<typeof userWithToken>>
let other: Awaited<ReturnType<typeof userWithToken>>

beforeAll(async () => {
  process.env.ALLOW_PRIVATE_FETCH = 'on'
  pace.leastMs = 0
  sequelize = await freshDatabase()
  site = createServer(handle)
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  queue = new JobQueue({ pollMs: 20 })
  defineArticleJobs(queue, sequelize)
  defineSerialJobs(queue, sequelize)
  await queue.start()
  app = createApp(sequelize, { queue })
  admin = await userWithToken('admin')
  member = await userWithToken('member', 'user')
  other = await userWithToken('other', 'user')
  await Library.create({ name: 'Books', type: 'books', folders: [tempDir('web-reading')] })
})
afterAll(async () => {
  delete process.env.ALLOW_PRIVATE_FETCH
  await queue.stop()
  site.close()
  await sequelize.close()
})

const idle = async () => {
  for (let i = 0; i < 400; i++) {
    if (!(await Job.count({ where: { status: ['queued', 'running'], type: ['articles.save', SERIAL_JOB] } }))) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('jobs still running')
}
/** The pages of a book's file, each checked to be well formed. */
async function bookOf(workId: string) {
  const edition = await Edition.findOne({ where: { workId } })
  const holding = await Holding.findOne({ where: { editionId: edition!.get('id') } })
  const file = await File.findOne({ where: { holdingId: holding!.get('id') } })
  const files = unzipSync(new Uint8Array(readFileSync(file!.get('path') as string)))
  for (const [n, d] of Object.entries(files)) if (/\.(xhtml|opf)$/.test(n)) expect([n, XMLValidator.validate(strFromU8(d))]).toEqual([n, true])
  return { path: file!.get('path') as string, size: Number(file!.get('size')), names: Object.keys(files), text: (n: string) => strFromU8(files[`OEBPS/${n}`]) }
}

describe('finding the article in a page', () => {
  it('keeps the text, names its pictures and drops the rest', () => {
    const a = extractArticle(article(), 'https://post.example/stories/last-lamp?utm_source=x')
    expect(a).toMatchObject({ title: 'The Last Lamp', author: 'Ada Marsh', site: 'Harbour Post', language: 'en-GB', date: '2024-03-09', canonical: 'https://post.example/stories/last-lamp', cover: 'https://post.example/img/cover.png' })
    expect(a.pictures).toEqual([{ name: 'bnx-picture-1', url: 'https://post.example/img/lamp.png' }])
    expect(a.html).toMatch(/href="https:\/\/post\.example\/more\?a=1&(amp;)?b=2"/)
    expect(a.html).not.toMatch(/mugs|Cookies|About us|alert/)
  })

  it('finds nothing in a page with nothing, and takes no canonical address of another site', () => {
    expect(extractArticle('<div id="app"></div>', 'https://post.example/').length).toBe(0)
    expect(extractArticle(article().replace('/stories/last-lamp', 'https://elsewhere.example/x'), 'https://post.example/a').canonical).toBeUndefined()
  })

  it('takes the links to other chapters out of a chapter', () => {
    const none = new Set<string>()
    expect(chapterBlocks('<p>Hello there.</p><p><a href="https://a.example/1">Previous Chapter</a> | <a href="https://a.example/2">Next Chapter »</a></p><p>Next chapter she would leave.</p>', none)).toEqual(['<p>Hello there.</p>', '<p>Next chapter she would leave.</p>'])
  })

  it('cleans addresses', () => {
    expect(pageAddress(' post.example/a?utm_source=mail&id=2#top ')).toBe('https://post.example/a?id=2')
    expect(addressKey('http://www.post.example/a/')).toBe(addressKey('https://post.example/a'))
    for (const wrong of ['', 'javascript:alert(1)', 'file:///etc/passwd', 'word']) expect(() => pageAddress(wrong)).toThrow('That is not a web address')
  })
})

describe('what a site allows', () => {
  it('reads robots.txt by the longest rule, for the group that names it', () => {
    const r = parseRobots('User-agent: *\nDisallow: /\nAllow: /open\nCrawl-delay: 7\n\nUser-agent: OtherBot\nUser-agent: Biblionox\nDisallow: /private\nAllow: /private/shared$\n# note\n')
    expect([r.allowed('/story/1'), r.allowed('/private/x'), r.allowed('/private/shared'), r.allowed('/private/shared/x'), r.delay]).toEqual([true, false, true, false, null])
    const all = parseRobots('User-agent: *\nDisallow: /\nAllow: /open\nDisallow: /*.php\nCrawl-delay: 7')
    expect([all.allowed('/open/a'), all.allowed('/open.php'), all.allowed('/x'), all.delay]).toEqual([true, false, false, 7])
    expect(parseRobots('User-agent: *\nDisallow:\n').allowed('/x')).toBe(true)
  })
})

describe('saving an article', () => {
  it('makes a book of it once, with its pictures and where it came from', async () => {
    const start = await request(app).post('/api/v2/articles').set(admin.auth).send({ url: `${base}/stories/last-lamp?utm_medium=mail` })
    expect(start.status).toBe(202)
    await idle()
    const job = (await request(app).get(`/api/v2/articles/jobs/${start.body.jobId}`).set(admin.auth)).body
    expect(job).toMatchObject({ status: 'done', error: null })
    const work = (await request(app).get(`/api/v2/works/${job.workId}`).set(admin.auth)).body
    expect(work).toMatchObject({ title: 'The Last Lamp', language: 'en-GB', editions: [{ format: 'ebook', publisher: 'Harbour Post', releaseDate: '2024-03-09' }] })
    const book = await bookOf(job.workId)
    expect(book.names.filter((n) => n.includes('images/'))).toEqual(['OEBPS/images/p1.png', 'OEBPS/images/p2.png'])
    expect(book.text('content.opf')).toContain(`<dc:source>${base}/stories/last-lamp</dc:source>`)
    expect(book.text('content.opf')).toContain('properties="cover-image"')
    expect(book.text('page-1.xhtml')).toContain('<h1>The Last Lamp</h1>')
    expect((await request(app).post('/api/v2/articles').set(admin.auth).send({ url: `${base}/stories/last-lamp#x` })).body).toEqual({ workId: job.workId })
    const list = (await request(app).get('/api/v2/articles').set(member.auth)).body
    expect(list).toMatchObject({ allowed: false, articles: [{ workId: job.workId, title: 'The Last Lamp', site: 'Harbour Post' }] })
  })

  it('says what is wrong with other addresses', async () => {
    const tried = async (path: string) => {
      const { jobId } = (await request(app).post('/api/v2/articles').set(admin.auth).send({ url: base + path })).body
      await idle()
      return (await request(app).get(`/api/v2/articles/jobs/${jobId}`).set(admin.auth)).body.error
    }
    expect(await tried('/empty')).toMatch(/^No article was found/)
    expect(await tried('/file.pdf')).toBe('That address is not a web page (application/pdf)')
    expect(await tried('/locked')).toMatch(/won't show this page/)
    expect((await request(app).post('/api/v2/articles').set(admin.auth).send({ url: 'nonsense' })).status).toBe(400)
    expect((await request(app).post('/api/v2/articles').set(member.auth).send({ url: base })).status).toBe(403)
  })
})

describe('serial feeds', () => {
  it('reads RSS and Atom, and the feeds a page names', () => {
    expect(parseSerialFeed(blog('https://t.example', 1, 2), 'https://t.example/feed')).toMatchObject({ title: 'Tidewater', author: 'Ada Marsh', paged: true, chapters: [{ title: 'Chapter 2: Tide & Time', link: 'https://t.example/story/2' }, { title: 'Chapter 1: Tide & Time' }] })
    const atom = parseSerialFeed('<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="es"><title>Marea</title><author><name>Ada</name></author><link rel="next" href="/atom?p=2"/><entry><id>a1</id><title>Uno</title><link href="/uno"/><published>2024-01-02T00:00:00Z</published><content type="html">&lt;p&gt;Hola&lt;/p&gt;</content></entry></feed>', 'https://t.example/atom')
    expect(atom).toMatchObject({ title: 'Marea', author: 'Ada', language: 'es', older: 'https://t.example/atom?p=2', chapters: [{ title: 'Uno', link: 'https://t.example/uno', html: '<p>Hola</p>' }] })
    expect(() => parseSerialFeed('<html><body>x</body></html>', 'https://t.example')).toThrow('This is not a feed')
    expect(feedsNamedIn('<link rel="alternate" type="application/rss+xml" href="/comments/feed"><link href="/feed?a=1&amp;b=2" type="application/atom+xml">', 'https://t.example/x')).toEqual(['https://t.example/feed?a=1&b=2', 'https://t.example/comments/feed'])
  })

  it('knows a whole chapter from the start of one', () => {
    expect(isWhole(`<p>${words('sea', 40)}</p>`)).toBe(true)
    expect(isWhole(`<p>${words('sea', 40)} Continue reading Chapter 3</p>`)).toBe(false)
    expect(isWhole('<p>Short.</p>')).toBe(false)
  })
})

describe('following a serial', () => {
  let serialId: string
  const check = async () => checkSerial(sequelize, serialId)

  it('starts with every chapter the feed and its older pages have, in order', async () => {
    chaptersOut = 5
    const look = (await request(app).post('/api/v2/serials/look').set(admin.auth).send({ url: `${base}/story` })).body
    expect(look).toMatchObject({ feedUrl: `${base}/feed`, title: 'Tidewater', author: 'Ada Marsh', chapters: 2, whole: true, pagesAllowed: true, followed: false })
    await saveUploadSettings({ members: true })
    const made = await request(app).post('/api/v2/serials').set(member.auth).send({ url: `${base}/story`, checkEveryHours: 12 })
    expect(made.status).toBe(201)
    serialId = made.body.id
    await idle()
    const [serial] = (await request(app).get('/api/v2/serials').set(member.auth)).body.serials
    expect(serial).toMatchObject({ title: 'Tidewater', chapters: 5, waiting: 0, excerpts: 0, checkEveryHours: 12, error: null, mine: true })
    const book = await bookOf(serial.workId)
    expect(book.names.filter((n) => n.includes('chapter-'))).toEqual([1, 2, 3, 4, 5].map((n) => `OEBPS/chapter-000${n}.xhtml`))
    expect(book.text('chapter-0001.xhtml')).toContain('<h1>Chapter 1: Tide &amp; Time</h1>')
    expect(book.text('chapter-0004.xhtml')).toContain('tide 4')
    expect(book.text('chapter-0004.xhtml')).toContain('<img src="images/c4-1.png"')
    expect(book.text('chapter-0004.xhtml')).not.toMatch(/Previous Chapter|count\.png/)
    // What the feed carries whole is not fetched again from the site.
    expect(seen.filter((p) => p.startsWith('/story/'))).toEqual([])
    expect((await request(app).post('/api/v2/serials').set(admin.auth).send({ url: `${base}/feed` })).body.error).toBe('That serial is already followed')
    expect(await Notification.count({ where: { event: 'serial.new-chapters' } })).toBe(0)
  })

  it('adds new chapters to the same book, keeps the pictures and tells its readers', async () => {
    const workId = (await Serial.findByPk(serialId))!.get('workId') as string
    const before = await bookOf(workId)
    await Work.update({ title: 'Tidewater, a serial' }, { where: { id: workId } })
    chaptersOut = 6
    await queue.enqueue(SERIAL_JOB, { serialId })
    await idle()
    const after = await bookOf(workId)
    expect(after.path).toBe(before.path)
    expect(after.size).toBeGreaterThan(before.size)
    expect(existsSync(`${after.path}.part`)).toBe(false)
    expect(after.names).toContain('OEBPS/images/c1-1.png')
    expect(after.names).toContain('OEBPS/chapter-0006.xhtml')
    expect(after.text('content.opf')).toContain('<dc:title>Tidewater, a serial</dc:title>')
    const news = await Notification.findAll({ where: { event: 'serial.new-chapters' } })
    expect(news.map((n) => [n.get('userId'), n.get('body')])).toEqual([[member.id, 'Tidewater, a serial: 1 new']])
    expect(await check()).toEqual({ added: 0, waiting: 0 })
  })

  it("reads a chapter's page when the feed has only its start and the site allows it", async () => {
    whole = false
    chaptersOut = 7
    expect(await check()).toEqual({ added: 1, waiting: 0 })
    const book = await bookOf((await Serial.findByPk(serialId))!.get('workId') as string)
    expect(book.text('chapter-0007.xhtml')).toContain('page 7')
    expect(book.text('chapter-0007.xhtml')).not.toContain('Menu')
  })

  it('keeps to the feed where the site forbids it, with a link to the rest', async () => {
    robots = 'User-agent: *\nDisallow: /story/\n'
    forgetRobots()
    chaptersOut = 8
    await check()
    expect(seen).not.toContain('/story/8')
    const chapter = await SerialChapter.findOne({ where: { serialId, number: 8 } })
    expect(chapter!.get('status')).toBe('excerpt')
    const page = (await bookOf((await Serial.findByPk(serialId))!.get('workId') as string)).text('chapter-0008.xhtml')
    expect(page).toContain('Short words.')
    expect(page).toContain(`href="${base}/story/8"`)
  })

  it('is changed and stopped by its owner or an admin; the book stays', async () => {
    const patch = (who: typeof admin, body: object) => request(app).patch(`/api/v2/serials/${serialId}`).set(who.auth).send(body)
    expect((await patch(other, { paused: true })).status).toBe(404)
    expect((await patch(member, { pages: 'all' })).status).toBe(400)
    expect((await patch(member, { paused: true, pages: 'feed' })).body).toMatchObject({ paused: true, pages: 'feed', nextCheckAt: null })
    const workId = (await Serial.findByPk(serialId))!.get('workId') as string
    expect((await request(app).delete(`/api/v2/serials/${serialId}`).set(admin.auth)).status).toBe(204)
    expect(await SerialChapter.count()).toBe(0)
    expect(await Work.findByPk(workId)).not.toBeNull()
  })

  it('waits longer after each failure and says why', async () => {
    chaptersOut = 1
    const made = await request(app).post('/api/v2/serials').set(admin.auth).send({ url: `${base}/feed` })
    await idle()
    chaptersOut = 0
    await expect(checkSerial(sequelize, made.body.id)).rejects.toThrow('The feed is gone (404)')
    const s = (await Serial.findByPk(made.body.id))!
    expect([s.get('failures'), s.get('lastError')]).toEqual([1, 'The feed is gone (404)'])
    await Work.destroy({ where: { id: s.get('workId') as string } })
    expect(await Serial.count()).toBe(0)
  })
})
