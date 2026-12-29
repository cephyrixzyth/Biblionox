import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { Op, type Sequelize } from 'sequelize'
import { decrypt, encrypt, MASK } from '../acquisition/secrets.js'
import { freeName } from '../acquisition/import.js'
import { findOrCreateWork } from '../acquisition/wanted.js'
import { filterVisibleWorkIds, type Access } from '../auth/access.js'
import { bookFolder, download, libraryFor, recordCopy } from '../discovery/add.js'
import { authorKey, normTitle } from '../discovery/service.js'
import { safeSegment } from '../housekeeping/template.js'
import type { JobQueue } from '../jobs/queue.js'
import { copyIntoPlace } from '../library/place.js'
import { APP_NAME } from '../meta.js'
import { Catalogue, Contributor, Work, WorkContributor } from '../model/index.js'
import { guardedFetch } from '../net/guard.js'
import { cacheDir } from '../sync/kepub.js'
import { CATALOGUE_FORMATS, kindOf, looksLike, type CatalogueFormat } from './formats.js'
import { fillSearch, readCatalogue, searchTemplate, type CatalogueBook, type CataloguePage } from './parse.js'

// Browsing other book catalogues (OPDS): a shop's or a publisher's, a free-book site's, or
// another library server's. The server fetches the pages, so a catalogue on the home network
// works from anywhere, and its name and password never reach the browser.

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const PAGE_LIMIT = 15_000_000
const PICTURE_LIMIT = 5_000_000
const FILE_LIMIT = { ebook: 500 * 1024 * 1024, comic: 2 * 1024 * 1024 * 1024, audiobook: 4 * 1024 * 1024 * 1024 }
const ACCEPT = 'application/opds+json, application/atom+xml;profile=opds-catalog, application/atom+xml, application/xml;q=0.8, */*;q=0.1'

/** An address as an admin types it, and a name and password taken out of it. */
export function catalogueAddress(input: unknown): string {
  const text = typeof input === 'string' ? input.trim().replace(/^opds:\/\//i, 'https://') : ''
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)
    if (!/^https?:$/.test(u.protocol) || !text) throw new Error('no')
    u.username = u.password = ''
    u.hash = ''
    return u.toString()
  } catch {
    throw bad('Give the address of the catalogue')
  }
}

/** How to reach a catalogue. Its own server may be on the home network, since an admin chose it. */
async function reach(c: Catalogue) {
  const origin = new URL(c.get('url') as string).origin
  const name = c.get('username') as string | null
  const sealed = c.get('password') as string | null
  const auth = name ? { Authorization: `Basic ${Buffer.from(`${name}:${sealed ? await decrypt(sealed) : ''}`).toString('base64')}` } : {}
  const own = (url: string) => new URL(url).origin === origin
  return {
    own,
    options: (url: string) => ({ allowPrivate: own(url), headersFor: (u: string) => ({ 'User-Agent': `${APP_NAME} (self-hosted library)`, ...(own(u) ? auth : {}) }) as Record<string, string> })
  }
}

async function read(res: Response, limit: number): Promise<Buffer> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length
    if (size > limit) throw bad('The catalogue sent too much')
    parts.push(part)
  }
  return Buffer.concat(parts)
}

async function fetchText(c: Catalogue, url: string): Promise<{ text: string; url: string }> {
  const { options } = await reach(c)
  let res: Response
  try {
    res = await guardedFetch(url, { headers: { Accept: ACCEPT }, signal: AbortSignal.timeout(30_000) }, options(url))
  } catch (err) {
    if ((err as Error).name === 'BadInput') throw err
    throw bad(`Could not reach the catalogue: ${(err as Error).message}`)
  }
  if (res.status === 401 || res.status === 403) throw bad('The catalogue asks for a name and password, or refused the ones it got')
  if (!res.ok) throw bad(`The catalogue answered with an error (${res.status})`)
  return { text: (await read(res, PAGE_LIMIT)).toString('utf8'), url: res.url || url }
}

function parsed(text: string, url: string): CataloguePage {
  try {
    return readCatalogue(text, url)
  } catch {
    throw bad('There is no book catalogue at that address. Look for an OPDS address on the site.')
  }
}

/** One page of a catalogue: its front page, a page it links to, or what a search finds. */
export async function browse(c: Catalogue, where: { at?: string; words?: string; template?: string } = {}): Promise<CataloguePage> {
  const home = c.get('url') as string
  if (where.words && where.template) {
    let template: string | undefined = where.template
    if (!/\{/.test(template)) {
      const about = await fetchText(c, catalogueAddress(template))
      template = searchTemplate(about.text, about.url)
    }
    if (!template) throw bad("This catalogue can't be searched")
    const url = fillSearch(template, where.words)
    const got = await fetchText(c, catalogueAddress(url))
    return parsed(got.text, got.url)
  }
  const got = await fetchText(c, where.at ? catalogueAddress(where.at) : home)
  return parsed(got.text, got.url)
}

/** A cover through this server, for a catalogue the browser can't reach or sign in to. */
export async function picture(c: Catalogue, at: string): Promise<{ type: string; data: Buffer }> {
  const url = catalogueAddress(at)
  const { options } = await reach(c)
  const res = await guardedFetch(url, { headers: { Accept: 'image/*' }, signal: AbortSignal.timeout(20_000) }, options(url))
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  // Drawings (SVG) can carry scripts, and nothing else belongs in a picture's place.
  if (!res.ok || !/^image\/(png|jpeg|gif|webp|avif)$/.test(type)) throw Object.assign(new Error('Not found'), { status: 404 })
  return { type, data: await read(res, PICTURE_LIMIT) }
}

/** Whether the browser may load a cover from its own address. */
export const openPicture = (c: Catalogue, cover: string) => cover.startsWith('data:') || (cover.startsWith('https:') && !c.get('username') && new URL(cover).origin !== new URL(c.get('url') as string).origin)

/** Which of these books are in the library already, and may be seen by whoever asks. */
export async function ownedAmong(books: CatalogueBook[], access: Access): Promise<Map<CatalogueBook, string>> {
  const out = new Map<CatalogueBook, string>()
  if (!books.length) return out
  const works = await Work.findAll({
    attributes: ['id', 'title'],
    where: { title: { [Op.in]: [...new Set(books.map((b) => b.title))] } },
    include: [{ model: WorkContributor, as: 'credits', attributes: ['role'], include: [{ model: Contributor, as: 'contributor', attributes: ['name'] }] }]
  })
  const visible = new Set(await filterVisibleWorkIds(access, works.map((w) => w.get('id') as string)))
  for (const b of books) {
    const wanted = b.authors.map(authorKey)
    const hit = works.find((w) => {
      if (!visible.has(w.get('id') as string) || normTitle(w.get('title') as string) !== normTitle(b.title)) return false
      const names = ((w.get('credits') as WorkContributor[]) ?? []).map((k) => authorKey((k.get('contributor') as Contributor | undefined)?.get('name') as string))
      return !wanted.length || !names.length || names.some((n) => wanted.includes(n))
    })
    if (hit) out.set(b, hit.get('id') as string)
  }
  return out
}

export async function saveCatalogue(input: Record<string, unknown>, existing?: Catalogue): Promise<{ catalogue: Catalogue; page: CataloguePage }> {
  const c = existing ?? Catalogue.build({ name: '', url: '' })
  const before = existing ? new URL(c.get('url') as string).origin : null
  if (input.url !== undefined || !existing) c.set('url', catalogueAddress(input.url))
  if (input.username !== undefined) c.set('username', String(input.username ?? '').trim().slice(0, 200) || null)
  if (typeof input.password === 'string' && input.password !== MASK) c.set('password', input.password ? await encrypt(input.password) : null)
  // A stored password goes to the server it was given for and no other.
  else if (before && c.get('password') && new URL(c.get('url') as string).origin !== before) throw bad('Type the password again, since the address of the catalogue changed')
  if (!c.get('username')) c.set('password', null)
  // Asked before anything is kept, so a wrong address is refused here.
  const page = await browse(c)
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 200) : undefined
  if (name || !c.get('name')) c.set('name', name || page.title.slice(0, 200) || new URL(c.get('url') as string).hostname)
  await c.save()
  return { catalogue: c, page }
}

export const CATALOGUE_JOB = 'catalogues.add'

export interface CatalogueOrder {
  catalogueId: string
  userId: string
  libraryId: string | null
  url: string
  format: CatalogueFormat
  book: { title: string; authors: string[]; summary?: string; language?: string; publisher?: string; series?: { name: string; position?: string } }
}

/** Checks what someone asked to add. The details come from the page they looked at. */
export function cleanOrder(input: Record<string, unknown>): Pick<CatalogueOrder, 'url' | 'format' | 'book'> {
  const format = input.format as CatalogueFormat
  if (!CATALOGUE_FORMATS.includes(format)) throw bad('That kind of file can\'t be added')
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
  const b = (input.book ?? {}) as Record<string, unknown>
  const title = text(b.title, 500)
  if (!title) throw bad('The book needs a title')
  const s = (b.series ?? {}) as Record<string, unknown>
  const name = text(s.name, 300)
  return {
    url: catalogueAddress(input.url),
    format,
    book: {
      title,
      authors: (Array.isArray(b.authors) ? b.authors : []).map((a) => text(a, 200)).filter((a): a is string => !!a).slice(0, 20),
      summary: text(b.summary, 5000),
      language: text(b.language, 35),
      publisher: text(b.publisher, 255),
      ...(name ? { series: { name, position: text(s.position, 20) } } : {})
    }
  }
}

/** Downloads a book from a catalogue and files it like any other. */
export async function addFromCatalogue(sequelize: Sequelize, order: CatalogueOrder): Promise<{ workId: string }> {
  const c = await Catalogue.findByPk(order.catalogueId)
  if (!c) throw new Error('That catalogue was removed')
  const kind = kindOf(order.format)
  const { library, root } = await libraryFor(order.libraryId, kind)
  const dir = path.join(cacheDir(), 'catalogues')
  mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, randomUUID())
  try {
    const { options } = await reach(c)
    await download(order.url, tmp, FILE_LIMIT[kind], options(order.url))
    const head = Buffer.alloc(1024)
    const fd = openSync(tmp, 'r')
    const n = readSync(fd, head, 0, head.length, 0)
    closeSync(fd)
    if (!looksLike(order.format, head.subarray(0, n))) throw new Error('The catalogue sent something else in place of the book')
    const { book } = order
    const { work } = await findOrCreateWork(sequelize, { title: book.title, authors: book.authors, language: book.language, description: book.summary, series: book.series && { name: book.series.name, position: book.series.position } })
    const folder = bookFolder(library, root, { title: book.title, authors: book.authors, format: kind })
    const file = freeName(folder, `${safeSegment(book.title) || 'Book'}.${order.format === 'kepub' ? 'kepub.epub' : order.format}`)
    await copyIntoPlace(tmp, file)
    await recordCopy(sequelize, work, library, { folder, format: kind, language: book.language, publisher: book.publisher, files: [{ path: file, size: statSync(file).size, ...(kind === 'audiobook' ? { trackIndex: 1 } : {}) }] })
    return { workId: work.get('id') as string }
  } finally {
    rmSync(tmp, { force: true })
  }
}

export function defineCatalogueJobs(queue: JobQueue, sequelize: Sequelize) {
  queue.define<CatalogueOrder & Record<string, unknown>, { workId?: string }>(CATALOGUE_JOB, {
    // Someone is waiting for the answer; they can press the button again.
    maxAttempts: 1,
    stages: [
      {
        name: 'download',
        async run(ctx) {
          ctx.state.workId = (await addFromCatalogue(sequelize, ctx.payload)).workId
          await queue.enqueue('metadata.match-work', { workId: ctx.state.workId }).catch(() => undefined)
        }
      }
    ]
  })
}
