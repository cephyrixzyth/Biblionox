import { Op } from 'sequelize'
import { say } from '../i18n/index.js'
import { accessFor, canSeeWork } from '../auth/access.js'
import { BookRequest, Edition, Holding, User, WantedItem, Work, WorkContributor, Contributor, type AcquireFormat } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { notify } from './engine.js'
import { normalise } from './release.js'
import { bookOf, hasLocalCopy, loadWork } from './wanted.js'

// Requests close themselves when the book turns up, however it got here: a download, a folder
// scan, the inbox or an upload.

const OPEN = ['pending', 'approved', 'downloading', 'failed']

/** A title without brackets or a leading article, split from its subtitle. */
function cleanTitle(title: string) {
  const [main, ...rest] = title.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').split(':')
  const clean = (s: string) => normalise(s).replace(/^(the|a|an) /, '')
  const sub = clean(rest.join(':'))
  // "A Novel" is not part of what a book is called.
  return { main: clean(main), sub: /^(a )?(novel|novella)$/.test(sub) ? '' : sub }
}

/** The same title; a subtitle only one of the two gives doesn't count against them. */
export function sameTitle(a: string, b: string) {
  const x = cleanTitle(a)
  const y = cleanTitle(b)
  return !!x.main && x.main === y.main && (!x.sub || !y.sub || x.sub === y.sub)
}

/** "Vale, Mira", "Mira Vale" and "M.V." spacing all come down to one spelling. */
export const authorKey = (name: string) => normalise(name.replace(/^([^,]+),\s*(.+)$/, '$2 $1')).replace(/ /g, '')

/** ISBN-10 and ISBN-13 spellings of one number. */
export function isbns(value: string): string[] {
  const s = value.replace(/[^0-9Xx]/g, '').toUpperCase()
  const check13 = (d: string) => String((10 - ([...d].reduce((n, c, i) => n + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10)
  const check10 = (d: string) => {
    const r = (11 - ([...d].reduce((n, c, i) => n + Number(c) * (10 - i), 0) % 11)) % 11
    return r === 10 ? 'X' : String(r)
  }
  if (s.length === 10) return [s, `978${s.slice(0, 9)}${check13(`978${s.slice(0, 9)}`)}`]
  if (s.length === 13 && s.startsWith('978')) return [s, `${s.slice(3, 12)}${check10(s.slice(3, 12))}`]
  return s ? [s] : []
}

export interface AskedBook {
  workId?: string | null
  isbn?: string | null
  title?: string | null
  author?: string | null
}

/**
 * Works that could be the book asked for, best evidence first: the record already named, the
 * ISBN, then the title and author. Without an author the title counts only when asked to.
 */
export async function matchingWorks(book: AskedBook, options: { titleAlone?: boolean } = {}): Promise<string[]> {
  const ids = new Set<string>()
  if (book.workId) ids.add(book.workId)
  const numbers = isbns(book.isbn ?? '')
  if (numbers.length) for (const e of await Edition.findAll({ where: { isbn: numbers }, attributes: ['workId'] })) ids.add(e.get('workId') as string)
  const { author, title } = book
  if (!title || (!author && !options.titleAlone)) return [...ids]
  const word = title.split(/[^\p{L}\p{N}]+/u).filter((w) => !/^(the|a|an)$/i.test(w)).sort((a, b) => b.length - a.length)[0]
  if (!word) return [...ids]
  const like = Work.sequelize!.getDialect() === 'postgres' ? Op.iLike : Op.like
  const works = await Work.findAll({
    where: { title: { [like]: `%${word}%` } },
    include: [{ model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] }],
    limit: 200
  })
  const wanted = author ? new Set([author, ...author.split(/\s*(?:&|;| and )\s*/)].map(authorKey)) : null
  for (const w of works) {
    const full = w.get('subtitle') ? `${w.get('title')}: ${w.get('subtitle')}` : (w.get('title') as string)
    if (!sameTitle(title, full)) continue
    if (!wanted || ((w.get('credits') as WorkContributor[]) ?? []).some((c) => wanted.has(authorKey((c.get('contributor') as Contributor).get('name') as string)))) ids.add(w.get('id') as string)
  }
  return [...ids]
}

/**
 * Marks a request answered by this book. Only the first caller gets true, so the person is told
 * once however many things notice the book arriving.
 */
export async function claimRequest(r: BookRequest, workId: string, from: string[] = OPEN) {
  const [n] = await BookRequest.update({ status: 'available', workId }, { where: { id: r.get('id'), status: { [Op.in]: from } } })
  return n === 1
}

async function close(host: PluginHost | undefined, r: BookRequest, workId: string, from?: string[]) {
  if (!(await claimRequest(r, workId, from))) return false
  const wanted = r.get('wantedId') ? await WantedItem.findByPk(r.get('wantedId') as string) : null
  if (wanted && ['wanted', 'upcoming'].includes(wanted.get('status') as string)) {
    if (wanted.get('workId') === workId) await wanted.update({ status: 'imported' })
    // The request's own record of the book is not looked for any more, unless a follow wants it too.
    else if (wanted.get('requestId') === r.get('id') && !wanted.get('followId')) await wanted.update({ status: 'ignored' })
  }
  const work = await loadWork(workId)
  const title = work ? bookOf(work).title : (r.get('title') as string)
  await notify(host, { event: 'request.ready', userIds: [r.get('userId') as string], title: say('Requested book ready'), body: say('{title} is already in the library.', { title }), link: `#/work/${workId}` })
  return true
}

async function seenBy(r: BookRequest, workId: string) {
  const user = await User.findByPk(r.get('userId') as string)
  return !!user && canSeeWork(await accessFor(user), workId)
}

/** Closes every open request whose book is now here in the asked format. Returns how many. */
export async function closeArrivedRequests(host: PluginHost | undefined) {
  let closed = 0
  for (const r of await BookRequest.findAll({ where: { status: { [Op.in]: OPEN } }, order: [['createdAt', 'ASC']], limit: 2000 })) {
    const asked = { workId: r.get('workId') as string | null, isbn: r.get('isbn') as string | null, title: r.get('title') as string, author: r.get('author') as string | null }
    for (const workId of await matchingWorks(asked)) {
      const work = await loadWork(workId)
      if (!work || !hasLocalCopy(work, r.get('format') as AcquireFormat) || !(await seenBy(r, workId))) continue
      if (await close(host, r, workId)) closed++
      break
    }
  }
  return closed
}

/** An admin says which book answers a request, for when the names don't match. */
export async function linkRequest(host: PluginHost | undefined, requestId: string, workId: string, deciderId: string) {
  const r = await BookRequest.findByPk(requestId)
  if (!r) throw new Error('Request not found')
  if (r.get('status') === 'available') throw new Error('This request is already in the library')
  const work = await loadWork(workId)
  if (!work) throw new Error('Book not found')
  if (!(await Holding.count({ include: [{ model: Edition, as: 'edition', where: { workId }, required: true }] }))) throw new Error('There is no copy of that book to give them')
  if (!(await seenBy(r, workId))) throw new Error("The person who asked can't see that book")
  await r.update({ decidedBy: deciderId, decidedAt: new Date() })
  await close(host, r, workId, [...OPEN, 'declined'])
  return (await BookRequest.findByPk(requestId))!
}

let waiting: NodeJS.Timeout | null = null

/** Looks at open requests a moment after a copy is added; a scan adding thousands looks once. */
export function watchArrivals(host: PluginHost | undefined, delayMs = 5000) {
  const soon = () => {
    if (waiting) return
    waiting = setTimeout(() => {
      waiting = null
      closeArrivedRequests(host).catch(() => undefined)
    }, delayMs)
    waiting.unref()
  }
  Holding.removeHook('afterCreate', 'arrivals')
  Holding.addHook('afterCreate', 'arrivals', (_holding, options) => {
    if (options.transaction) options.transaction.afterCommit(soon)
    else soon()
  })
}
