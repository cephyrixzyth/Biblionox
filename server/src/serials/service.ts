import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { Op, type Sequelize } from 'sequelize'
import { freeName } from '../acquisition/import.js'
import { addressKey, pageAddress } from '../articles/save.js'
import { chapterBlocks, type Extracted } from '../articles/extract.js'
import { fetchPage, fetchPictures, withPictures } from '../articles/fetch.js'
import { bookFolder, libraryFor, recordCopy } from '../discovery/add.js'
import { cleanHtml, decodeEntities, esc, plainText } from '../documents/markup.js'
import { packEpub } from '../documents/epub.js'
import { safeSegment } from '../housekeeping/template.js'
import { offload } from '../jobs/offload.js'
import { addWork } from '../library/catalog.js'
import { Contributor, File, Serial, SerialChapter, SERIAL_PAGES, Work, WorkContributor, type SerialPages } from '../model/index.js'
import { robotsFor } from '../net/robots.js'
import { fetchFeed } from '../podcasts/feed.js'
import { feedsNamedIn, parseSerialFeed, type FeedChapter, type SerialFeed } from './feed.js'

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

/**
 * Sites whose terms don't let programs collect their pages, whatever their robots.txt says. Their
 * feeds are offered for following, so those are still read.
 */
const FEED_ONLY = ['royalroad.com', 'scribblehub.com', 'wattpad.com', 'webnovel.com', 'tapas.io', 'archiveofourown.org', 'fanfiction.net', 'patreon.com']
const feedOnly = (url: string) => {
  const host = new URL(url).hostname.toLowerCase()
  return FEED_ONLY.some((h) => host === h || host.endsWith(`.${h}`))
}

/** A feed entry with this much text is taken for the whole chapter and not the start of one. */
const WHOLE_CHAPTER = 1500
/** Older pages of a feed looked through when a serial is first followed. */
const MOST_ARCHIVE_PAGES = 60
const MOST_CHAPTERS = 3000
/** Time one check may spend on one serial; the rest of its chapters wait for the next round. */
const BUDGET_MS = 4 * 60_000
const MOST_TRIES = 3

/** Tests don't wait between pages. */
export const pace = { leastMs: 2000 }
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted || ms <= 0) return resolve()
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
  })

const textOf = (html: string | undefined) => (html ? plainText(cleanHtml(html)) : '')
/** Chapters whose text ends by pointing at the rest of it. */
const CUT_SHORT = /(\[?(…|\.\.\.|&hellip;)\]?|(continue reading|read more|keep reading|seguir leyendo)[^.]{0,80})\s*$/i
export const isWhole = (html: string | undefined) => {
  const text = textOf(html)
  return text.length >= WHOLE_CHAPTER && !CUT_SHORT.test(text.replace(/\s*The post .{0,300} appeared first on .{0,200}$/i, ''))
}

export interface Look {
  feedUrl: string
  title: string
  author: string | null
  description: string | null
  chapters: number
  newest: string | null
  /** The feed carries whole chapters. */
  whole: boolean
  /** The site lets programs read its chapter pages. */
  pagesAllowed: boolean
  followed: string | null
}

async function mayFetch(url: string): Promise<boolean> {
  if (feedOnly(url)) return false
  const u = new URL(url)
  return (await robotsFor(url)).allowed(u.pathname + u.search)
}

/** Reads the feed at an address, or the one named on the page there. */
async function feedAt(input: unknown): Promise<{ url: string; feed: SerialFeed }> {
  const url = pageAddress(typeof input === 'string' ? input.replace(/^feed:(\/\/)?/i, '') : input)
  const read = async (address: string) => {
    const got = await fetchFeed(address)
    return { url: got.url, feed: parseSerialFeed(got.xml ?? '', got.url) }
  }
  try {
    return await read(url)
  } catch (err) {
    if (!/not a feed|not valid XML/.test((err as Error).message)) throw err
  }
  const page = await fetchPage(url)
  const named = feedsNamedIn(page.html, page.url)
  if (!named.length) throw bad('There is no feed at that address, and the page names none')
  return read(named[0])
}

/** What following an address would bring, before anyone decides. */
export async function lookAt(input: unknown): Promise<Look> {
  const { url, feed } = await feedAt(input)
  const newest = feed.chapters.map((c) => c.publishedAt).filter((d): d is Date => !!d).sort((a, b) => +b - +a)[0]
  const linked = feed.chapters.find((c) => c.link)?.link
  const known = await Serial.findOne({ where: { feedHash: addressKey(url) } })
  return {
    feedUrl: url,
    title: feed.title,
    author: feed.author ?? null,
    description: feed.description?.slice(0, 1000) ?? null,
    chapters: feed.chapters.length,
    newest: newest?.toISOString() ?? null,
    whole: feed.chapters.length > 0 && feed.chapters.filter((c) => isWhole(c.html)).length * 2 >= feed.chapters.length,
    pagesAllowed: linked ? await mayFetch(linked) : false,
    followed: (known?.get('id') as string | undefined) ?? null
  }
}

export function cleanSerial(input: Record<string, unknown>) {
  const out: { title?: string; author?: string | null; pages?: SerialPages; checkEveryHours?: number; paused?: boolean } = {}
  if (typeof input.title === 'string' && input.title.trim()) out.title = input.title.trim().slice(0, 500)
  if (typeof input.author === 'string') out.author = input.author.trim().slice(0, 255) || null
  if (input.pages !== undefined) {
    if (!(SERIAL_PAGES as readonly unknown[]).includes(input.pages)) throw bad(`pages must be one of ${SERIAL_PAGES.join(', ')}`)
    out.pages = input.pages as SerialPages
  }
  if (input.checkEveryHours !== undefined) {
    const hours = Number(input.checkEveryHours)
    if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 30) throw bad('checkEveryHours must be between 1 and 720')
    out.checkEveryHours = hours
  }
  if (typeof input.paused === 'boolean') out.paused = input.paused
  return out
}

/** Starts following a serial. Its chapters come with the first check. */
export async function followSerial(input: Record<string, unknown>, userId: string): Promise<Serial> {
  const { url, feed } = await feedAt(input.url)
  if (await Serial.findOne({ where: { feedHash: addressKey(url) } })) throw bad('That serial is already followed')
  const libraryId = typeof input.libraryId === 'string' && input.libraryId ? input.libraryId : null
  const { library } = await libraryFor(libraryId, 'ebook')
  return Serial.create({
    ...cleanSerial(input),
    title: cleanSerial(input).title ?? (feed.title || new URL(url).hostname),
    author: cleanSerial(input).author ?? feed.author ?? null,
    libraryId: library.get('id'),
    addedBy: userId,
    feedUrl: url,
    feedHash: addressKey(url),
    description: feed.description?.slice(0, 20_000) ?? null,
    siteUrl: feed.siteUrl ?? null,
    imageUrl: feed.imageUrl ?? null,
    language: feed.language ?? null,
    nextCheckAt: new Date()
  })
}

/** Oldest first, by date where there is one, else the other way round from the feed. */
const inOrder = (chapters: FeedChapter[]) =>
  chapters.every((c) => c.publishedAt)
    ? chapters.map((c, i) => ({ c, i })).sort((a, b) => +a.c.publishedAt! - +b.c.publishedAt! || b.i - a.i).map((x) => x.c)
    : [...chapters].reverse()

/** The feed's entries, and on the first check those its older pages have too. */
async function entriesOf(serial: Serial, feed: SerialFeed, url: string, first: boolean, signal?: AbortSignal): Promise<FeedChapter[]> {
  const all = new Map(feed.chapters.map((c) => [c.key, c]))
  if (!first) return [...all.values()]
  let next = feed.older
  let page = 1
  for (let n = 0; n < MOST_ARCHIVE_PAGES && all.size < MOST_CHAPTERS && !signal?.aborted; n++) {
    let address: string
    if (next) address = next
    else if (feed.paged) {
      const u = new URL(url)
      u.searchParams.set('paged', String(++page))
      address = u.toString()
    } else break
    await wait(pace.leastMs, signal)
    let more: SerialFeed
    try {
      const got = await fetchFeed(address, {}, signal)
      more = parseSerialFeed(got.xml ?? '', got.url)
    } catch {
      // Past the last page, or an archive that is gone: what is here is what there is.
      break
    }
    const before = all.size
    for (const c of more.chapters) if (!all.has(c.key)) all.set(c.key, c)
    if (all.size === before) break
    next = feed.older ? more.older : undefined
    if (feed.older && !next) break
  }
  return [...all.values()].slice(0, MOST_CHAPTERS)
}

const hrefOf = (n: number) => `chapter-${String(n).padStart(4, '0')}.xhtml`

/** The pictures already in the book, so that adding a chapter doesn't fetch the earlier ones again. */
function picturesIn(file: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>()
  try {
    for (const [name, data] of Object.entries(unzipSync(new Uint8Array(readFileSync(file)), { filter: (f) => /^OEBPS\/images\//.test(f.name) }))) out.set(name.slice('OEBPS/'.length), data)
  } catch {
    // A file that can't be read is made again without them.
  }
  return out
}

/** Gets one chapter's text. Returns its pictures, named as the text names them. */
async function fillChapter(serial: Serial, chapter: SerialChapter, signal?: AbortSignal): Promise<Map<string, Uint8Array>> {
  const pages = serial.get('pages') as SerialPages
  const given = (chapter.get('html') as string | null) ?? undefined
  const link = chapter.get('link') as string | null
  const number = chapter.get('number') as number
  const useFeed = pages === 'feed' || !link || (pages === 'auto' && isWhole(given)) || !(await mayFetch(link))
  let html: string
  let pictures: { name: string; url: string }[]
  let whole = true
  if (useFeed) {
    const found = named(given ?? '', link ?? (serial.get('siteUrl') as string | null) ?? (serial.get('feedUrl') as string))
    html = found.html
    pictures = found.pictures
    whole = isWhole(given)
  } else {
    const rules = await robotsFor(link)
    await wait(Math.max(pace.leastMs, Math.min(rules.delay ?? 0, 60) * 1000), signal)
    const page = await fetchPage(link, signal)
    const found = await offload<Extracted>('articles/extract', 'extractArticle', [page.html, page.url])
    if (found.length < 200) throw new Error('No text was found on the chapter\'s page')
    html = found.html
    pictures = found.pictures
  }
  const got = await fetchPictures(pictures, `c${number}-`, signal)
  chapter.set({ html: withPictures(html, got), status: whole ? 'text' : 'excerpt' })
  await chapter.save()
  return new Map([...got.values()].map((p) => [p.file, p.data]))
}

/** The pictures of a feed entry, named as extractArticle names a page's. */
function named(html: string, base: string) {
  const pictures: { name: string; url: string }[] = []
  const out = html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    try {
      const url = new URL(decodeEntities(src?.[1] ?? src?.[2] ?? ''), base)
      // A picture one dot wide only counts readers.
      if (!/^https?:$/.test(url.protocol) || /\s(width|height)\s*=\s*["']?1["'\s/>]/i.test(tag)) return ''
      const name = `bnx-picture-${pictures.length + 1}`
      pictures.push({ name, url: url.toString() })
      return `<img src="${name}" alt="${esc(decodeEntities(/\salt\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? ''))}">`
    } catch {
      return ''
    }
  })
  return { html: out, pictures }
}

/** Writes the book from its chapters: a new file the first time, the same file from then on. */
async function writeBook(sequelize: Sequelize, serial: Serial, fresh: Map<string, Uint8Array>): Promise<boolean> {
  // Up to the first chapter still to come, so that no chapter ever moves once it is in the book.
  const all = await SerialChapter.findAll({ where: { serialId: serial.get('id') }, order: [['number', 'ASC']] })
  const waiting = all.findIndex((c) => c.get('status') === 'new')
  const chapters = waiting < 0 ? all : all.slice(0, waiting)
  if (!chapters.length) return false
  const file = serial.get('fileId') ? await File.findByPk(serial.get('fileId') as string) : null
  if (serial.get('fileId') && !file) throw new Error('The book\'s file is no longer in the library')
  const at = file?.get('path') as string | undefined
  const images = at && existsSync(at) ? picturesIn(at) : new Map<string, Uint8Array>()
  for (const [name, data] of fresh) images.set(name, data)
  if (!images.has('images/cover.jpg') && !images.has('images/cover.png') && serial.get('imageUrl')) {
    for (const p of (await fetchPictures([{ name: 'cover', url: serial.get('imageUrl') as string }], '')).values()) images.set(`images/cover${path.extname(p.file)}`, p.data)
  }
  const names = new Set(images.keys())
  const work = serial.get('workId') ? await Work.findByPk(serial.get('workId') as string) : null
  // Someone may have renamed it in the library since.
  const title = (work?.get('title') as string | undefined) ?? (serial.get('title') as string)
  const writers = work ? (await WorkContributor.findAll({ where: { workId: work.get('id'), role: 'author' }, include: [{ model: Contributor, as: 'contributor' }], order: [['position', 'ASC']] })).map((c) => (c.get('contributor') as Contributor).get('name') as string) : []
  const author = writers[0] ?? (serial.get('author') as string | null) ?? undefined
  const epub = packEpub({
    id: (serial.get('id') as string).replace(/-/g, ''),
    title,
    author,
    language: (serial.get('language') as string | null) ?? undefined,
    description: (serial.get('description') as string | null) ?? undefined,
    source: (serial.get('siteUrl') as string | null) ?? (serial.get('feedUrl') as string),
    modified: new Date(),
    pages: chapters.map((c) => {
      const name = c.get('title') as string
      const blocks = chapterBlocks((c.get('html') as string | null) ?? '', names)
      const link = c.get('link') as string | null
      const titled = blocks[0] && /^<h[1-3]>/.test(blocks[0]) && plainText(blocks[0]).toLowerCase() === name.toLowerCase()
      return {
        href: hrefOf(c.get('number') as number),
        title: name,
        blocks: [...(titled ? [] : [`<h1>${esc(name)}</h1>`]), ...blocks, ...(c.get('status') === 'excerpt' && link ? [`<p><a href="${esc(link)}">${esc(new URL(link).hostname)}</a></p>`] : [])]
      }
    }),
    images,
    cover: [...names].find((n) => n.startsWith('images/cover.'))
  })
  if (file && at) {
    // Written beside it first, so a reader never sees half a book.
    writeFileSync(`${at}.part`, epub)
    renameSync(`${at}.part`, at)
    file.set({ size: statSync(at).size, mtime: new Date() })
    await file.save()
    await Work.update({ updatedAt: new Date() }, { where: { id: serial.get('workId') as string } })
    return true
  }
  const { library, root } = await libraryFor(serial.get('libraryId') as string | null, 'ebook')
  const folder = bookFolder(library, root, { title, authors: author ? [author] : [], format: 'ebook' })
  const to = freeName(folder, `${safeSegment(title) || 'Serial'}.epub`)
  writeFileSync(to, epub)
  const made = await addWork(sequelize, { title, description: (serial.get('description') as string | null) ?? undefined, language: (serial.get('language') as string | null) ?? undefined, contributors: author ? [{ name: author, role: 'author' as const }] : [] })
  const copy = await recordCopy(sequelize, made, library, { folder: path.dirname(to), format: 'ebook', language: serial.get('language') as string | null, files: [{ path: to, size: statSync(to).size }] })
  serial.set({ workId: made.get('id'), fileId: copy.files[0].get('id'), libraryId: library.get('id') })
  await serial.save()
  return true
}

/** Looks for new chapters, gets their text and adds them to the book. Errors are kept on the serial and thrown. */
export async function checkSerial(sequelize: Sequelize, serialId: string, signal?: AbortSignal): Promise<{ added: number; waiting: number }> {
  const serial = await Serial.findByPk(serialId)
  if (!serial) throw new Error('That serial is no longer followed')
  const started = Date.now()
  try {
    const first = !serial.get('lastCheckedAt')
    const got = await fetchFeed(serial.get('feedUrl') as string, first ? {} : { etag: serial.get('etag') as string | null, lastModified: serial.get('lastModified') as string | null }, signal)
    if (got.xml !== null) {
      const feed = parseSerialFeed(got.xml, got.url)
      const known = new Set((await SerialChapter.findAll({ attributes: ['guidHash'], where: { serialId } })).map((c) => c.get('guidHash') as string))
      const news = inOrder((await entriesOf(serial, feed, got.url, first, signal)).filter((c) => !known.has(c.key)))
      if (signal?.aborted) return { added: 0, waiting: 0 }
      let number = known.size
      await SerialChapter.bulkCreate(
        news.map((c) => ({ serialId, number: ++number, guidHash: c.key, title: c.title || `${number}`, link: c.link ?? null, publishedAt: c.publishedAt ?? null, status: 'new', html: c.html ?? null }))
      )
      serial.set({ etag: got.etag?.slice(0, 255) ?? null, lastModified: got.lastModified?.slice(0, 100) ?? null, ...(feed.imageUrl ? { imageUrl: feed.imageUrl } : {}) })
      if (got.movedPermanently && !(await Serial.count({ where: { feedHash: addressKey(got.url), id: { [Op.ne]: serialId } } }))) serial.set({ feedUrl: got.url, feedHash: addressKey(got.url) })
    }
    // From here on the feed's part is done, whatever happens to a chapter.
    serial.set({ lastCheckedAt: new Date() })
    await serial.save()

    const waiting = await SerialChapter.findAll({ where: { serialId, status: 'new' }, order: [['number', 'ASC']] })
    const fresh = new Map<string, Uint8Array>()
    let done = 0
    let problem: Error | null = null
    for (const c of waiting) {
      if (signal?.aborted || Date.now() - started > BUDGET_MS) break
      try {
        for (const [name, data] of await fillChapter(serial, c, signal)) fresh.set(name, data)
      } catch (err) {
        if (signal?.aborted) break
        problem = err as Error
        const tries = (c.get('tries') as number) + 1
        // Given up on: the book goes on with what the feed said of it.
        c.set({ tries, ...(tries >= MOST_TRIES ? { status: 'excerpt' } : {}) })
        await c.save()
        if (tries < MOST_TRIES) break
      }
      done++
    }
    if (done) await writeBook(sequelize, serial, fresh)
    const left = waiting.length - done
    const again = left && !problem ? 0 : (serial.get('checkEveryHours') as number) * 3_600_000
    serial.set({ nextCheckAt: new Date(Date.now() + (problem && left ? Math.min(again, 3_600_000) : again)), lastError: problem?.message.slice(0, 2000) ?? null, failures: 0 })
    await serial.save()
    return { added: done, waiting: left }
  } catch (err) {
    const failures = (serial.get('failures') as number) + 1
    const hours = Math.min((serial.get('checkEveryHours') as number) * 2 ** Math.min(failures - 1, 5), 24 * 7)
    serial.set({ failures, lastError: (err as Error).message.slice(0, 2000), nextCheckAt: new Date(Date.now() + hours * 3_600_000) })
    await serial.save()
    throw err
  }
}
