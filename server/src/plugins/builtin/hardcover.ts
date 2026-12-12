import type { Plugin, PluginManifest, Tracker, TrackerContext, TrackerEntry, TrackerMatch, TrackerPage, TrackerQuery, TrackerState, TrackerStatus } from '@biblionox/sdk'
import { score } from './meta-util.js'
import { day, done, graphql, notSupported, statusOf, tokenFrom } from './tracker-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.hardcover',
  name: 'Hardcover',
  version: '1.0.0',
  sdk: 1,
  description: 'Keeps your Hardcover shelves in step: status, progress, star ratings and read dates, both ways. Uses the API token from your Hardcover account settings.',
  provides: ['tracker'],
  permissions: ['network', 'secrets'],
  tracker: { kinds: ['book', 'audiobook'], pull: true, push: true, ratings: true, idKey: 'hardcover' },
  connectionSettings: {
    type: 'object',
    properties: { token: { type: 'string', title: 'API token (hardcover.app, Settings, API)', secret: true } },
    required: ['token']
  },
  homepage: 'https://hardcover.app'
}

const API = 'https://api.hardcover.app/v1/graphql'
const SITE = 'https://hardcover.app'

/** Hardcover's status ids. */
export const STATUS_IDS: Record<TrackerStatus, number> = { want: 1, reading: 2, finished: 3, paused: 4, dnf: 5 }
const STATUS_BY_ID: Record<number, TrackerStatus> = { 1: 'want', 2: 'reading', 3: 'finished', 4: 'paused', 5: 'dnf' }

interface Creds {
  token: string
  userId: number
}

const url = (ctx: TrackerContext) => ctx.endpoints?.graphql ?? API
const creds = (ctx: TrackerContext): Creds => {
  const c = ctx.credentials as Partial<Creds> | undefined
  const token = c?.token ?? (ctx.settings.token as string | undefined)
  if (!token) throw new Error('Hardcover needs an API token')
  return { token, userId: Number(c?.userId ?? 0) }
}
const auth = (token: string) => ({ authorization: `Bearer ${token.replace(/^Bearer\s+/i, '')}` })
const q = <T>(ctx: TrackerContext, query: string, variables: Record<string, unknown> = {}) => graphql<T>(url(ctx), query, variables, auth(creds(ctx).token), 'Hardcover')

async function me(ctx: TrackerContext, token: string) {
  const data = await graphql<{ me: { id: number; username: string }[] | { id: number; username: string } }>(url(ctx), 'query { me { id username } }', {}, auth(token), 'Hardcover')
  const row = Array.isArray(data.me) ? data.me[0] : data.me
  if (!row) throw new Error('Hardcover did not recognise this token')
  return row
}

interface SearchHit {
  document?: { id?: string | number; title?: string; author_names?: string[]; release_year?: number; slug?: string; image?: { url?: string } }
}

interface UserBook {
  id: number
  book_id: number
  status_id?: number | null
  rating?: number | null
  updated_at?: string | null
  book?: { title?: string; slug?: string; contributions?: { author?: { name?: string } }[] }
  edition?: { isbn_13?: string | null; isbn_10?: string | null; asin?: string | null; pages?: number | null } | null
  user_book_reads?: { id: number; started_at?: string | null; finished_at?: string | null; progress_pages?: number | null; progress_seconds?: number | null }[]
}

export function entryOf(ub: UserBook): TrackerEntry {
  const reads = ub.user_book_reads ?? []
  const last = reads[reads.length - 1]
  const pages = ub.edition?.pages ?? undefined
  return {
    remoteId: String(ub.book_id),
    title: ub.book?.title ?? '',
    authors: (ub.book?.contributions ?? []).map((c) => c.author?.name).filter((n): n is string => !!n),
    isbn: ub.edition?.isbn_13 ?? ub.edition?.isbn_10 ?? undefined,
    asin: ub.edition?.asin ?? undefined,
    url: ub.book?.slug ? `${SITE}/books/${ub.book.slug}` : undefined,
    status: ub.status_id ? STATUS_BY_ID[ub.status_id] : undefined,
    rating: ub.rating ? Math.round(ub.rating * 4) / 4 : undefined,
    startedAt: last?.started_at ?? undefined,
    finishedAt: last?.finished_at ?? undefined,
    pages: last?.progress_pages ?? undefined,
    seconds: last?.progress_seconds ?? undefined,
    progress: last?.progress_pages && pages ? Math.min(1, last.progress_pages / pages) : undefined,
    updatedAt: ub.updated_at ?? undefined
  }
}

const USER_BOOK_FIELDS = `id book_id status_id rating updated_at
  book { title slug contributions { author { name } } }
  edition { isbn_13 isbn_10 asin pages }
  user_book_reads(order_by: { id: asc }) { id started_at finished_at progress_pages progress_seconds }`

const PAGE = 100

export const tracker: Tracker = {
  async begin(ctx) {
    const token = tokenFrom({ token: ctx.settings.token as string })
    if (!token) throw new Error('Paste your Hardcover API token')
    const user = await me(ctx, token)
    return done({ token, userId: user.id }, user.username)
  },
  async finish(ctx, input) {
    const token = tokenFrom(input) ?? (ctx.settings.token as string)
    const user = await me(ctx, token)
    return done({ token, userId: user.id }, user.username)
  },
  async test(ctx) {
    const user = await me(ctx, creds(ctx).token)
    return { ok: true, account: user.username }
  },
  async search(ctx, query: TrackerQuery): Promise<TrackerMatch[]> {
    if (query.externalIds?.hardcover) return [{ remoteId: query.externalIds.hardcover, title: query.title, confidence: 1 }]
    if (query.isbn) {
      const isbn = query.isbn.replace(/-/g, '')
      const data = await q<{ editions: { book_id: number; book?: { title?: string; slug?: string; contributions?: { author?: { name?: string } }[] } }[] }>(
        ctx,
        `query ($isbn: String!) { editions(where: { _or: [{ isbn_13: { _eq: $isbn } }, { isbn_10: { _eq: $isbn } }] }, limit: 1) { book_id book { title slug contributions { author { name } } } } }`,
        { isbn }
      )
      const e = data.editions[0]
      if (e) return [{ remoteId: String(e.book_id), title: e.book?.title ?? query.title, authors: (e.book?.contributions ?? []).map((c) => c.author?.name ?? '').filter(Boolean), url: e.book?.slug ? `${SITE}/books/${e.book.slug}` : undefined, confidence: 1 }]
    }
    const text = [query.title, query.author].filter(Boolean).join(' ')
    const data = await q<{ search: { results: { hits?: SearchHit[] } | string } }>(ctx, `query ($q: String!) { search(query: $q, query_type: "Book", per_page: 8, page: 1) { results } }`, { q: text })
    const results = typeof data.search.results === 'string' ? (JSON.parse(data.search.results) as { hits?: SearchHit[] }) : data.search.results
    return (results.hits ?? [])
      .map((h) => h.document)
      .filter((d): d is NonNullable<SearchHit['document']> => !!d?.id)
      .map((d) => ({
        remoteId: String(d.id),
        title: d.title ?? '',
        authors: d.author_names ?? [],
        year: d.release_year ? String(d.release_year) : undefined,
        url: d.slug ? `${SITE}/books/${d.slug}` : undefined,
        coverUrl: d.image?.url,
        confidence: score({ title: query.title, author: query.author }, d.title, d.author_names)
      }))
      .sort((a, b) => b.confidence - a.confidence)
  },
  async library(ctx, cursor): Promise<TrackerPage> {
    const { userId } = creds(ctx)
    const offset = Number(cursor ?? 0)
    const data = await q<{ user_books: UserBook[] }>(
      ctx,
      `query ($uid: Int!, $offset: Int!) { user_books(where: { user_id: { _eq: $uid } }, limit: ${PAGE}, offset: $offset, order_by: { id: asc }) { ${USER_BOOK_FIELDS} } }`,
      { uid: userId, offset }
    )
    return { entries: data.user_books.map(entryOf), cursor: data.user_books.length === PAGE ? String(offset + PAGE) : undefined }
  },
  async update(ctx, remoteId, state: TrackerState, previous?: TrackerState) {
    const { userId } = creds(ctx)
    const bookId = Number(remoteId)
    const found = await q<{ user_books: UserBook[] }>(ctx, `query ($uid: Int!, $book: Int!) { user_books(where: { user_id: { _eq: $uid }, book_id: { _eq: $book } }, limit: 1) { ${USER_BOOK_FIELDS} } }`, { uid: userId, book: bookId })
    const status = statusOf(state)
    const object: Record<string, unknown> = {}
    if (status) object.status_id = STATUS_IDS[status]
    if (state.rating !== undefined) object.rating = state.rating
    let ub = found.user_books[0]
    let userBookId = ub?.id
    if (!ub) {
      const made = await q<{ insert_user_book: { id?: number; error?: string | null } }>(ctx, `mutation ($object: UserBookCreateInput!) { insert_user_book(object: $object) { id error } }`, { object: { book_id: bookId, ...object } })
      if (made.insert_user_book.error) throw new Error(`Hardcover: ${made.insert_user_book.error}`)
      if (!made.insert_user_book.id) throw new Error('Hardcover did not add the book')
      userBookId = made.insert_user_book.id
      ub = { id: userBookId, book_id: bookId, user_book_reads: [] }
    } else if (Object.keys(object).length && (object.status_id !== ub.status_id || (object.rating !== undefined && object.rating !== ub.rating))) {
      const upd = await q<{ update_user_book: { id?: number; error?: string | null } }>(ctx, `mutation ($id: Int!, $object: UserBookUpdateInput!) { update_user_book(id: $id, object: $object) { id error } }`, { id: ub.id, object })
      if (upd.update_user_book.error) throw new Error(`Hardcover: ${upd.update_user_book.error}`)
    }

    // The read-through: dates and progress. A new start date after a finished read is a re-read.
    const read: Record<string, unknown> = {}
    if (state.startedAt) read.started_at = day(state.startedAt)
    if (state.finishedAt && status === 'finished') read.finished_at = day(state.finishedAt)
    if (state.pages !== undefined) read.progress_pages = Math.round(state.pages)
    if (state.seconds !== undefined) read.progress_seconds = Math.round(state.seconds)
    const changed = Object.keys(read).some((k) => {
      const prevKey = { started_at: 'startedAt', finished_at: 'finishedAt', progress_pages: 'pages', progress_seconds: 'seconds' }[k] as keyof TrackerState
      return !previous || (k.endsWith('_at') ? day(previous[prevKey] as string) : previous[prevKey]) !== read[k]
    })
    if (Object.keys(read).length && changed) {
      const reads = ub.user_book_reads ?? []
      const last = reads[reads.length - 1]
      const reread = last?.finished_at && read.started_at && String(read.started_at) > day(last.finished_at)!
      if (last && !reread) {
        const r = await q<{ update_user_book_read: { id?: number; error?: string | null } }>(ctx, `mutation ($id: Int!, $object: DatesReadInput!) { update_user_book_read(id: $id, object: $object) { id error } }`, { id: last.id, object: read })
        if (r.update_user_book_read.error) throw new Error(`Hardcover: ${r.update_user_book_read.error}`)
      } else {
        const r = await q<{ insert_user_book_read: { id?: number; error?: string | null } }>(
          ctx,
          `mutation ($ub: Int!, $read: DatesReadInput!) { insert_user_book_read(user_book_id: $ub, user_book_read: $read) { id error } }`,
          { ub: userBookId, read }
        )
        if (r.insert_user_book_read.error) throw new Error(`Hardcover: ${r.insert_user_book_read.error}`)
      }
    }
    return { remoteId: String(bookId), url: ub.book?.slug ? `${SITE}/books/${ub.book.slug}` : undefined }
  },
  pushHighlights: notSupported('highlights')
}

const plugin: Plugin = {
  register(api) {
    api.register('tracker', tracker)
  }
}
export default plugin
