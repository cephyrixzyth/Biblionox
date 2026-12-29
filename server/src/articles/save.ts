import { createHash } from 'node:crypto'
import { statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import { bookFolder, libraryFor, recordCopy } from '../discovery/add.js'
import { freeName } from '../acquisition/import.js'
import { blocksOf, cleanHtml } from '../documents/markup.js'
import { packEpub, pagesOf } from '../documents/epub.js'
import { safeSegment } from '../housekeeping/template.js'
import { offload } from '../jobs/offload.js'
import type { JobQueue } from '../jobs/queue.js'
import { addWork } from '../library/catalog.js'
import { WebArticle } from '../model/index.js'
import type { Extracted } from './extract.js'
import { fetchPage, fetchPictures, withPictures } from './fetch.js'

export const ARTICLE_JOB = 'articles.save'

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
/** Added by newsletters and social sites; the page is the same without them. */
const TRACKING = /^(utm_\w+|fbclid|gclid|mc_[ce]id|igshid|ref_src|_hsenc|_hsmi)$/i

/** An address as typed or shared, cleaned so that one page has one address. */
export function pageAddress(input: unknown): string {
  const text = typeof input === 'string' ? input.trim() : ''
  let u: URL
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`)
  } catch {
    throw bad('That is not a web address')
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) throw bad('That is not a web address')
  u.hash = ''
  u.username = u.password = ''
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key)
  return u.toString()
}

export const addressKey = (url: string) => createHash('sha256').update(url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')).digest('hex')

/** The book already made from a page, if there is one. */
export const articleAt = (url: string) => WebArticle.findOne({ where: { urlHash: addressKey(url) } })

/** Fetches a page, finds the article in it and puts it in the library as an EPUB. */
export async function saveArticle(sequelize: Sequelize, input: { url: string; userId?: string | null; libraryId?: string | null }, signal?: AbortSignal): Promise<{ workId: string }> {
  const url = pageAddress(input.url)
  const known = await articleAt(url)
  if (known) return { workId: known.get('workId') as string }
  const { library, root } = await libraryFor(input.libraryId ?? null, 'ebook')
  const page = await fetchPage(url, signal)
  const found = await offload<Extracted>('articles/extract', 'extractArticle', [page.html, page.url])
  if (found.length < 200) throw new Error('No article was found on that page. Pages that need a sign-in, or that build themselves in the browser, can\'t be saved.')
  // The page's own address for itself catches the same article reached by another link.
  const home = found.canonical ? pageAddress(found.canonical) : url
  const same = home === url ? null : await articleAt(home)
  if (same) return { workId: same.get('workId') as string }

  const site = found.site ?? new URL(page.url).hostname.replace(/^www\./, '')
  const title = found.title || site
  const wanted = found.cover ? [...found.pictures, { name: 'cover', url: found.cover }] : found.pictures
  const pictures = await fetchPictures(wanted, 'p', signal)
  const images = new Map([...pictures.values()].map((p) => [p.file, p.data]))
  const blocks = blocksOf(cleanHtml(withPictures(found.html, pictures), new Set(images.keys())))
  const pages = pagesOf([...(blocks.some((b) => b.startsWith('<h1')) ? [] : [`<h1>${cleanHtml(title).replace(/<\/?p>/g, '')}</h1>`]), ...blocks])
  pages.at(-1)!.blocks.push(`<p><a href="${home.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">${cleanHtml(site).replace(/<\/?p>/g, '')}</a></p>`)
  const authors = found.author ? [found.author] : [site]
  const epub = packEpub({
    id: addressKey(home).slice(0, 32),
    title,
    author: authors[0],
    language: found.language,
    description: found.summary,
    publisher: site,
    source: home,
    date: found.date,
    modified: new Date(),
    pages: pages.map((p, i) => ({ ...p, href: `page-${i + 1}.xhtml` })),
    images,
    cover: pictures.get('cover')?.file
  })
  const folder = bookFolder(library, root, { title, authors, format: 'ebook' })
  const file = freeName(folder, `${safeSegment(title) || 'Article'}.epub`)
  writeFileSync(file, epub)
  const work = await addWork(sequelize, { title, description: found.summary, language: found.language, contributors: authors.map((name) => ({ name, role: 'author' as const })) })
  await recordCopy(sequelize, work, library, { folder: path.dirname(file), format: 'ebook', language: found.language, publisher: site, releaseDate: found.date, files: [{ path: file, size: statSync(file).size }] })
  await WebArticle.create({ workId: work.get('id'), url: home, urlHash: addressKey(home), site: site.slice(0, 200), savedBy: input.userId ?? null })
  return { workId: work.get('id') as string }
}

export function defineArticleJobs(queue: JobQueue, sequelize: Sequelize) {
  queue.define<{ url: string; userId?: string; libraryId?: string | null }, { workId?: string }>(ARTICLE_JOB, {
    // Someone is waiting for the answer; they can press the button again.
    maxAttempts: 1,
    stages: [
      {
        name: 'save',
        async run(ctx) {
          ctx.state.workId = (await saveArticle(sequelize, ctx.payload, ctx.signal)).workId
        }
      }
    ]
  })
}
