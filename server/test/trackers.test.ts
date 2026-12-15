import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { recordProgress } from '../src/library/progress.js'
import { Annotation, Edition, HistoryPending, Holding, Job, Library, Read, ReadingShelf, Series, TrackerAccount, TrackerLink, Work, WorkUserState } from '../src/model/index.js'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin/index.js'
import { PluginHost } from '../src/plugins/host.js'
import { setTrackerEndpoints } from '../src/trackers/accounts.js'
import { csvDate, parseCsv, readHistoryCsv } from '../src/trackers/history.js'
import { defineTrackerJobs, syncSoon, TRACKER_SYNC_JOB } from '../src/trackers/jobs.js'
import { sameState } from '../src/trackers/sync.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'
import { standIn, type StandInRequest } from './helpers/standin.js'

const sequelize = await freshDatabase()
const queue = new JobQueue({ pollMs: 20 })
const host = new PluginHost({ folder: tempDir('tracker-plugins'), builtins: BUILTIN_PLUGINS, timeoutMs: 10_000 })
defineTrackerJobs(queue, host, { reschedule: false })
const app = createApp(sequelize, { queue, plugins: host })
let me: Awaited<ReturnType<typeof userWithToken>>
let books: Library
let manga: Library

const sync = async (accountId: string, full = false) => {
  const res = await request(app).post(`/api/v2/trackers/accounts/${accountId}/sync`).set(me.auth).send({ full })
  expect(res.status).toBe(202)
  await queue.drain()
  return (await TrackerAccount.findByPk(accountId))!
}

async function bookWith(title: string, author: string, extra: { isbn?: string; pageCount?: number } = {}) {
  const w = await addWork(sequelize, { title, contributors: [{ name: author, role: 'author' }], editions: [{ format: 'ebook', isbn: extra.isbn, pageCount: extra.pageCount, holdings: [{ kind: 'local', libraryId: books.get('id') as string }] }] })
  const holding = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: w.get('id') } }] })
  return { workId: w.get('id') as string, holdingId: holding!.get('id') as string }
}

beforeAll(async () => {
  await host.discover()
  me = await userWithToken('tracker-reader', 'user')
  books = await Library.create({ name: 'Books', type: 'books', folders: [] })
  manga = await Library.create({ name: 'Manga', type: 'manga', folders: [] })
})
afterAll(async () => {
  await host.close()
  await sequelize.close()
})

describe('helpers', () => {
  it('parses CSV with quotes, doubled quotes and line breaks', () => {
    expect(parseCsv('a,b,c\n"x, y","he said ""hi""","two\nlines"\r\n')).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'he said "hi"', 'two\nlines']
    ])
    expect(csvDate('2023/01/05')).toBe('2023-01-05')
  })

  it('compares states by what a tracker shows', () => {
    expect(sameState({ status: 'reading', progress: 0.5, startedAt: '2025-01-02T10:00:00Z' }, { status: 'reading', progress: 0.502, startedAt: '2025-01-02T23:00:00Z' })).toBe(true)
    expect(sameState({ status: 'reading', rating: 4 }, { status: 'reading', rating: 4.5 })).toBe(false)
  })
})

describe('Hardcover (two-way, against a stand-in)', () => {
  const state = { userBooks: [] as Record<string, unknown>[], nextId: 100, mutations: [] as { op: string; vars: Record<string, unknown> }[] }
  let svc: Awaited<ReturnType<typeof standIn>>
  let accountId: string
  let harbor: { workId: string; holdingId: string }
  let lamp: { workId: string; holdingId: string }

  const answer = (req: StandInRequest) => {
    if (req.headers.authorization !== 'Bearer hc-token') return { body: { errors: [{ message: 'invalid token' }] } }
    const { query, variables } = req.json() as { query: string; variables: Record<string, unknown> }
    if (/^\s*query\s*{\s*me/.test(query)) return { body: { data: { me: [{ id: 7, username: 'reader7' }] } } }
    if (query.includes('editions(')) return { body: { data: { editions: variables.isbn === '9780000000011' ? [{ book_id: 501, book: { title: 'Harbor Signal', slug: 'harbor-signal' } }] : [] } } }
    if (query.includes('search(')) return { body: { data: { search: { results: { hits: [{ document: { id: 502, title: 'The Lamp at Night', author_names: ['Wren Writer'], slug: 'the-lamp' } }] } } } } }
    if (query.includes('user_books(') && 'book' in variables) return { body: { data: { user_books: state.userBooks.filter((u) => u.book_id === variables.book) } } }
    if (query.includes('user_books(')) return { body: { data: { user_books: (variables.offset as number) === 0 ? state.userBooks : [] } } }
    for (const op of ['insert_user_book_read', 'update_user_book_read', 'insert_user_book', 'update_user_book']) {
      if (query.includes(`${op}(`)) {
        state.mutations.push({ op, vars: variables })
        if (op === 'insert_user_book') {
          const obj = variables.object as Record<string, unknown>
          const id = state.nextId++
          state.userBooks.push({ id, book_id: obj.book_id, status_id: obj.status_id, rating: obj.rating ?? null, user_book_reads: [], book: { title: 'x', slug: 'harbor-signal' } })
          return { body: { data: { [op]: { id, error: null } } } }
        }
        if (op === 'insert_user_book_read') {
          const ub = state.userBooks.find((u) => u.id === variables.ub)!
          ;(ub.user_book_reads as unknown[]).push({ id: state.nextId++, ...(variables.read as object) })
        }
        return { body: { data: { [op]: { id: 1, error: null } } } }
      }
    }
  }

  beforeAll(async () => {
    svc = await standIn(answer)
    setTrackerEndpoints('builtin.hardcover', { graphql: `${svc.url}/v1/graphql` })
    harbor = await bookWith('Harbor Signal', 'Ada Example', { isbn: '9780000000011', pageCount: 300 })
    lamp = await bookWith('The Lamp at Night', 'Wren Writer')
  })
  afterAll(async () => {
    setTrackerEndpoints('builtin.hardcover', null)
    await svc.close()
  })

  it('lists the trackers and links with a token, keeping it sealed', async () => {
    const types = await request(app).get('/api/v2/trackers/types').set(me.auth)
    expect(types.body.types.map((t: { pluginId: string }) => t.pluginId)).toEqual(expect.arrayContaining(['builtin.hardcover', 'builtin.anilist-sync', 'builtin.myanimelist', 'builtin.mangaupdates-sync', 'builtin.readwise']))
    const bad = await request(app).post('/api/v2/trackers/accounts').set(me.auth).send({ pluginId: 'builtin.hardcover', settings: { token: 'wrong' } })
    expect(bad.status).toBe(400)
    expect(await TrackerAccount.count()).toBe(0)
    const res = await request(app).post('/api/v2/trackers/accounts').set(me.auth).send({ pluginId: 'builtin.hardcover', settings: { token: 'hc-token' } })
    expect(res.status).toBe(201)
    expect(res.body.step.kind).toBe('done')
    expect(res.body.account).toMatchObject({ name: 'reader7', status: 'linked', options: { push: true, pull: true, ratings: true, highlights: false } })
    expect(res.body.account.settings.token).not.toBe('hc-token')
    accountId = res.body.account.id
    const raw = await TrackerAccount.findByPk(accountId)
    expect(String(raw!.get('credentials'))).not.toContain('hc-token')
  })

  it('pushes status, rating and pages; links by ISBN and by a confident search', async () => {
    await recordProgress({ userId: me.id, holdingId: harbor.holdingId, fraction: 0.25 })
    await WorkUserState.create({ userId: me.id, workId: harbor.workId, rating: 4.5 })
    await recordProgress({ userId: me.id, holdingId: lamp.holdingId, fraction: 1, finished: true })
    const account = await sync(accountId)
    expect(account.get('lastError')).toBeNull()
    expect(account.get('lastResult')).toMatchObject({ pushed: 2, linked: 2, unmatched: 0 })
    const added = state.mutations.filter((m) => m.op === 'insert_user_book').map((m) => m.vars.object)
    expect(added).toEqual(expect.arrayContaining([{ book_id: 501, status_id: 2, rating: 4.5 }, { book_id: 502, status_id: 3 }]))
    const read = state.mutations.find((m) => m.op === 'insert_user_book_read' && (m.vars.read as { progress_pages?: number }).progress_pages === 75)
    expect(read).toBeTruthy()
    expect((await Work.findByPk(lamp.workId))!.get('externalIds')).toMatchObject({ hardcover: '502' })
    // Nothing changed: nothing sent.
    const before = state.mutations.length
    await sync(accountId, true)
    expect(state.mutations.length).toBe(before)
  })

  it('reads changes made on Hardcover back, and keeps books that are not in the library', async () => {
    const ub = state.userBooks.find((u) => u.book_id === 501)!
    Object.assign(ub, { status_id: 3, rating: 5, updated_at: new Date(Date.now() + 60_000).toISOString(), user_book_reads: [{ id: 9, started_at: '2026-01-02', finished_at: '2026-02-03', progress_pages: 300 }], edition: { isbn_13: '9780000000011', pages: 300 } })
    state.userBooks.push({ id: 900, book_id: 777, status_id: 1, rating: null, updated_at: new Date().toISOString(), book: { title: 'Far Away Book', contributions: [{ author: { name: 'Some One' } }] }, edition: { isbn_13: '9780000000999' }, user_book_reads: [] })
    const before = state.mutations.length
    const account = await sync(accountId)
    expect(account.get('lastResult')).toMatchObject({ applied: 1, pending: 1 })
    const st = await WorkUserState.findOne({ where: { userId: me.id, workId: harbor.workId } })
    expect(st!.get('status')).toBe('finished')
    expect(st!.get('rating')).toBe(5)
    const reads = await Read.findAll({ where: { userId: me.id, workId: harbor.workId, source: 'builtin.hardcover' } })
    expect(reads.map((r) => [r.get('outcome'), (r.get('finishedAt') as Date).toISOString().slice(0, 10)])).toEqual([['finished', '2026-02-03']])
    expect(await HistoryPending.count({ where: { userId: me.id, source: 'builtin.hardcover', externalId: '777' } })).toBe(1)
    // What came from Hardcover isn't sent back to it.
    expect(state.mutations.slice(before).filter((m) => m.op.startsWith('update_user_book') && !m.op.endsWith('_read'))).toEqual([])
  })

  it('keeps private books out', async () => {
    const secret = await bookWith('Secret Diary', 'Me Myself')
    await WorkUserState.create({ userId: me.id, workId: secret.workId, status: 'reading', private: true })
    await sync(accountId)
    expect(await TrackerLink.count({ where: { subjectId: secret.workId } })).toBe(0)
  })

  it('lets a person pick the entry for a book that did not link', async () => {
    svc.server.removeAllListeners('request')
    const quiet = await standIn((req) => {
      const { query } = req.json() as { query: string }
      if (query.includes('search(')) return { body: { data: { search: { results: { hits: [{ document: { id: 610, title: 'Quite Different', author_names: ['Nobody'] } }] } } } } }
      return answer(req)
    })
    setTrackerEndpoints('builtin.hardcover', { graphql: `${quiet.url}/v1/graphql` })
    const odd = await bookWith('An Obscure Pamphlet', 'Anon')
    await WorkUserState.create({ userId: me.id, workId: odd.workId, status: 'want' })
    await sync(accountId)
    const links = await request(app).get(`/api/v2/trackers/accounts/${accountId}/links?status=unmatched`).set(me.auth)
    const link = links.body.links.find((l: { subjectId: string }) => l.subjectId === odd.workId)
    expect(link.candidates[0]).toMatchObject({ remoteId: '610' })
    const put = await request(app).put(`/api/v2/trackers/accounts/${accountId}/links/${link.id}`).set(me.auth).send({ remoteId: '610' })
    expect(put.body.status).toBe('linked')
    const before = state.mutations.length
    await sync(accountId)
    expect(state.mutations.slice(before).find((m) => m.op === 'insert_user_book')?.vars.object).toEqual({ book_id: 610, status_id: 1 })
    const page = await request(app).get(`/api/v2/works/${odd.workId}/trackers`).set(me.auth)
    expect(page.body.trackers[0]).toMatchObject({ service: 'Hardcover', link: { remoteId: '610', status: 'linked' } })
    await quiet.close()
  })

  it("keeps other people's accounts private", async () => {
    const other = await userWithToken('someone-else', 'user')
    expect((await request(app).get('/api/v2/trackers/accounts').set(other.auth)).body.accounts).toEqual([])
    expect((await request(app).post(`/api/v2/trackers/accounts/${accountId}/sync`).set(other.auth)).status).toBe(404)
  })
})

describe('manga scrobbling', () => {
  let seriesId: string

  beforeAll(async () => {
    for (const n of [1, 2, 3, 4]) {
      const w = await addWork(sequelize, { title: `Chapter ${n}`, series: [{ name: 'Tide Runner', position: String(n) }], editions: [{ format: 'comic', holdings: [{ kind: 'local', libraryId: manga.get('id') as string }] }] })
      const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: w.get('id') } }] })
      if (n <= 3) await recordProgress({ userId: me.id, holdingId: h!.get('id') as string, fraction: 1, finished: true })
      if (n === 4) await recordProgress({ userId: me.id, holdingId: h!.get('id') as string, fraction: 0.3 })
    }
    const s = await Series.findOne({ where: { name: 'Tide Runner' } })
    seriesId = s!.get('id') as string
    s!.set('externalIds', { anilist: '123', mal: '456', mangaupdates: '77' })
    await s!.save()
  })

  it('AniList: token flow, then the chapter count of the series', async () => {
    const saves: Record<string, unknown>[] = []
    const svc = await standIn((req) => {
      expect(req.headers.authorization).toBe('Bearer al-token')
      const { query, variables } = req.json() as { query: string; variables: Record<string, unknown> }
      if (query.includes('Viewer')) return { body: { data: { Viewer: { id: 5, name: 'mangafan' } } } }
      if (query.includes('MediaListCollection')) return { body: { data: { MediaListCollection: { lists: [{ entries: [{ mediaId: 123, status: 'CURRENT', progress: 1, score: 0, updatedAt: 1, media: { id: 123, title: { english: 'Tide Runner' } } }] }] } } } }
      if (query.includes('SaveMediaListEntry')) {
        saves.push(variables)
        return { body: { data: { SaveMediaListEntry: { id: 1, media: { siteUrl: 'https://anilist.co/manga/123' } } } } }
      }
    })
    setTrackerEndpoints('builtin.anilist-sync', { graphql: svc.url })
    const begin = await request(app).post('/api/v2/trackers/accounts').set(me.auth).send({ pluginId: 'builtin.anilist-sync', settings: { clientId: '4242' } })
    expect(begin.body.step).toMatchObject({ kind: 'external-url', url: 'https://anilist.co/api/v2/oauth/authorize?client_id=4242&response_type=token' })
    const id = begin.body.account.id
    const fin = await request(app).post(`/api/v2/trackers/accounts/${id}/finish`).set(me.auth).send({ pastedUrl: 'https://anilist.co/api/v2/oauth/pin#access_token=al-token&token_type=Bearer&expires_in=31536000' })
    expect(fin.body.account).toMatchObject({ status: 'linked', name: 'mangafan' })
    const account = await sync(id)
    expect(account.get('lastError')).toBeNull()
    expect(saves).toEqual([expect.objectContaining({ mediaId: 123, status: 'CURRENT', progress: 3 })])
    const link = await TrackerLink.findOne({ where: { accountId: id, subjectType: 'series', subjectId: seriesId } })
    expect(link!.get('remoteId')).toBe('123')
    setTrackerEndpoints('builtin.anilist-sync', null)
    await svc.close()
  })

  it('MyAnimeList: PKCE sign-in, refresh, then the list status', async () => {
    const patches: URLSearchParams[] = []
    const tokens: URLSearchParams[] = []
    let verifier = ''
    const svc = await standIn((req) => {
      if (req.path === '/oauth/token') {
        const form = new URLSearchParams(req.body)
        tokens.push(form)
        if (form.get('grant_type') === 'authorization_code') expect(form.get('code_verifier')).toBe(verifier)
        return { body: { access_token: `mal-${tokens.length}`, refresh_token: 'r', expires_in: form.get('grant_type') === 'authorization_code' ? 1 : 3600 } }
      }
      if (req.path === '/v2/users/@me') return { body: { name: 'malfan' } }
      if (req.path === '/v2/users/@me/mangalist') return { body: { data: [], paging: {} } }
      if (req.path === '/v2/manga/456/my_list_status') {
        expect(req.headers.authorization).toBe('Bearer mal-2')
        patches.push(new URLSearchParams(req.body))
        return { body: { status: 'reading' } }
      }
    })
    setTrackerEndpoints('builtin.myanimelist', { api: `${svc.url}/v2`, auth: `${svc.url}/oauth` })
    const begin = await request(app).post('/api/v2/trackers/accounts').set(me.auth).send({ pluginId: 'builtin.myanimelist', settings: { clientId: 'abc' } })
    expect(begin.body.step.kind).toBe('external-url')
    const url = new URL(begin.body.step.url)
    verifier = url.searchParams.get('code_challenge')!
    expect(url.searchParams.get('code_challenge_method')).toBe('plain')
    const id = begin.body.account.id
    const wrong = await request(app).post(`/api/v2/trackers/accounts/${id}/finish`).set(me.auth).send({ pastedUrl: 'https://example.org/cb?code=xyz&state=nope' })
    expect(wrong.status).toBe(400)
    const fin = await request(app).post(`/api/v2/trackers/accounts/${id}/finish`).set(me.auth).send({ pastedUrl: `https://example.org/cb?code=xyz&state=${url.searchParams.get('state')}` })
    expect(fin.body.account).toMatchObject({ status: 'linked', name: 'malfan' })
    const account = await sync(id)
    expect(account.get('lastError')).toBeNull()
    // The first token ran out at once, so the sync refreshed it.
    expect(tokens.map((t) => t.get('grant_type'))).toEqual(['authorization_code', 'refresh_token'])
    expect(patches[0].get('status')).toBe('reading')
    expect(patches[0].get('num_chapters_read')).toBe('3')
    setTrackerEndpoints('builtin.myanimelist', null)
    await svc.close()
  })

  it('MangaUpdates: signs in with a password and adds the series to the reading list', async () => {
    const posts: { path: string; body: unknown }[] = []
    const svc = await standIn((req) => {
      if (req.path === '/v1/account/login') {
        expect(req.json()).toEqual({ username: 'mu', password: 'pw' })
        return { body: { status: 'success', context: { session_token: 'mu-session', uid: 1 } } }
      }
      expect(req.headers.authorization).toBe('Bearer mu-session')
      if (req.path === '/v1/lists') return { body: [] }
      if (req.path === '/v1/lists/series/77') return { status: 404, body: {} }
      if (req.path.startsWith('/v1/lists/series')) {
        posts.push({ path: req.path, body: req.json() })
        return { body: { status: 'success' } }
      }
    })
    setTrackerEndpoints('builtin.mangaupdates-sync', { api: `${svc.url}/v1` })
    const res = await request(app).post('/api/v2/trackers/accounts').set(me.auth).send({ pluginId: 'builtin.mangaupdates-sync', settings: { username: 'mu', password: 'pw' } })
    expect(res.body.account.options).toMatchObject({ push: true, pull: true })
    const account = await sync(res.body.account.id)
    expect(account.get('lastError')).toBeNull()
    expect(posts).toEqual([{ path: '/v1/lists/series', body: [{ series: { id: 77 }, list_id: 0, status: { chapter: 3 } }] }])
    setTrackerEndpoints('builtin.mangaupdates-sync', null)
    await svc.close()
  })

  it('MangaUpdates: reads every list back, page by page, and never takes chapters away', async () => {
    const posts: { path: string; body: unknown }[] = []
    const searches: string[] = []
    let remote = { list_id: 102, type: 'complete', chapter: 40 }
    const svc = await standIn((req) => {
      if (req.path === '/v1/account/login') return { body: { status: 'success', context: { session_token: 'mu-session', uid: 1 } } }
      if (req.path === '/v1/lists') return { body: [{ list_id: 0, type: 'read' }, { list_id: 102, type: 'complete', custom: true }, { list_id: 9, type: 'something-new' }] }
      const search = /^\/v1\/lists\/(\d+)\/search$/.exec(req.path)
      if (search) {
        const { page } = req.json() as { page: number }
        searches.push(`${search[1]}:${page}`)
        // The first list has two pages; the series is on whichever list it is on now.
        const other = { record: { series: { id: 500 + page, title: `Not here ${page}` }, status: { chapter: 1 } } }
        const mine = { record: { series: { id: 77, title: 'Tide Runner', url: 'https://example.org/77' }, status: { chapter: remote.chapter } }, metadata: { user_rating: 8 } }
        const here = Number(search[1]) === remote.list_id ? [mine] : []
        return { body: search[1] === '0' ? { total_hits: 2, per_page: 1, results: page === 1 ? [other] : here.length ? here : [other] } : { total_hits: here.length, per_page: 100, results: here } }
      }
      if (req.path === '/v1/lists/series/77') return { body: { series: { id: 77 }, list_id: remote.list_id, list_type: remote.type } }
      if (req.path.startsWith('/v1/lists/series')) {
        posts.push({ path: req.path, body: req.json() })
        return { body: { status: 'success' } }
      }
    })
    setTrackerEndpoints('builtin.mangaupdates-sync', { api: `${svc.url}/v1` })
    const res = await request(app).post('/api/v2/trackers/accounts').set(me.auth).send({ pluginId: 'builtin.mangaupdates-sync', settings: { username: 'mu2', password: 'pw' } })
    const id = res.body.account.id
    const account = await sync(id)
    expect(account.get('lastError')).toBeNull()
    expect(searches).toEqual(['0:1', '0:2', '102:1'])
    const link = async () => (await TrackerLink.findOne({ where: { accountId: id, subjectId: seriesId } }))!
    expect((await link()).get('lastSent')).toMatchObject({ status: 'finished', chapters: 40, rating: 4 })
    // Three chapters read here: the finished series with 40 stays as it is.
    expect(posts).toEqual([])

    // Read further on the service: that becomes the new starting point.
    remote = { list_id: 0, type: 'read', chapter: 41 }
    await sync(id, true)
    expect((await link()).get('lastSent')).toMatchObject({ status: 'reading', chapters: 41 })
    expect(posts).toEqual([])

    // Read further here: sent, and the series stays on the list someone made for it.
    remote = { list_id: 102, type: 'read', chapter: 2 }
    await (await link()).update({ lastSent: { status: 'reading', chapters: 2 } })
    await sync(id, true)
    expect(posts).toEqual([{ path: '/v1/lists/series/update', body: [{ series: { id: 77 }, list_id: 102, status: { chapter: 3 } }] }])
    await TrackerAccount.destroy({ where: { id } })
    setTrackerEndpoints('builtin.mangaupdates-sync', null)
    await svc.close()
  })
})

describe('syncing soon after reading', () => {
  it('queues one sync per sending account, some minutes after the first page', async () => {
    const reader = await userWithToken('soon-reader', 'user')
    const account = (over: object) => TrackerAccount.create({ userId: reader.id, pluginId: 'builtin.hardcover', status: 'linked', options: {}, ...over })
    const sending = await account({})
    const mine = [sending, await account({ pluginId: 'builtin.readwise', options: { push: false } }), await account({ pluginId: 'builtin.anilist-sync', status: 'sign-in' })].map((a) => a.get('id'))
    const { holdingId } = await bookWith('Soon Book', 'Ada Example')
    const jobs = async () => (await Job.findAll({ where: { type: TRACKER_SYNC_JOB, status: 'queued' } })).filter((j) => mine.includes((j.get('payload') as { accountId?: string }).accountId))
    const before = Date.now()
    await recordProgress({ userId: reader.id, holdingId, fraction: 0.1 }, undefined, { journal: false })
    await new Promise((r) => setTimeout(r, 100))
    expect(await jobs()).toHaveLength(0)
    for (const fraction of [0.2, 0.3, 0.4]) await recordProgress({ userId: reader.id, holdingId, fraction })
    await vi.waitFor(async () => expect(await jobs()).toHaveLength(1))
    const [job] = await jobs()
    expect(job.get('payload')).toEqual({ accountId: sending.get('id') })
    expect((job.get('runAfter') as Date).getTime()).toBeGreaterThanOrEqual(before + 9 * 60_000)
    // After a restart the waiting job is found, not doubled.
    await syncSoon(queue, reader.id, 60_000)
    expect(await jobs()).toHaveLength(1)
    await syncSoon(queue, reader.id, 0)
    expect(await jobs()).toHaveLength(1)
    await Job.destroy({ where: { id: job.get('id') } })
  })
})

describe('Readwise highlights', () => {
  it('sends each highlight once, and again after an edit', async () => {
    const batches: { highlights: Record<string, unknown>[] }[] = []
    const svc = await standIn((req) => {
      expect(req.headers.authorization).toBe('Token rw-token')
      if (req.path === '/api/v2/auth/') return { status: 204, body: '' }
      if (req.path === '/api/v2/highlights/') {
        batches.push(req.json() as { highlights: Record<string, unknown>[] })
        return { body: [] }
      }
    })
    setTrackerEndpoints('builtin.readwise', { api: `${svc.url}/api/v2` })
    const book = await bookWith('Quote Book', 'Ada Example')
    const a = await Annotation.create({ userId: me.id, workId: book.workId, kind: 'highlight', text: 'The sea was calm.', note: 'nice', locator: 'page:12', source: 'web', externalKey: 'k1' })
    await Annotation.create({ userId: me.id, workId: book.workId, kind: 'bookmark', source: 'web', externalKey: 'k2' })
    const res = await request(app).post('/api/v2/trackers/accounts').set(me.auth).send({ pluginId: 'builtin.readwise', settings: { token: 'rw-token' } })
    const id = res.body.account.id
    await sync(id)
    expect(batches).toHaveLength(1)
    expect(batches[0].highlights).toEqual([expect.objectContaining({ text: 'The sea was calm.', note: 'nice', title: 'Quote Book', author: 'Ada Example', location: 12, location_type: 'page', category: 'books' })])
    await sync(id)
    expect(batches).toHaveLength(1)
    await a.update({ note: 'very nice' })
    await sync(id)
    expect(batches).toHaveLength(2)
    setTrackerEndpoints('builtin.readwise', null)
    await svc.close()
  })
})

describe('Goodreads and StoryGraph imports', () => {
  const goodreads = [
    'Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies',
    '11,"Brass Horizon (Skyline, #2)",Ada Example,"Example, Ada",,"=""0000000001""","=""9780000000101""",4,3.9,P,Paperback,300,2020,2019,2024/03/09,2024/01/01,"favorites, sci-fi","favorites (#1), sci-fi (#3)",read,"Loved it, truly.",,,2,0',
    '12,Not Here Yet,Some Author,"Author, Some",,"=""""","=""9780000000202""",0,4.1,P,Hardcover,200,2021,2021,,2024/02/01,to-read,to-read (#4),to-read,,,,0,0'
  ].join('\n')
  const storygraph = [
    'Title,Authors,Contributors,ISBN/UID,Format,Read Status,Date Added,Last Date Read,Dates Read,Read Count,Moods,Pace,Character- or Plot-Driven?,Strong Character Development?,Loveable Characters?,Diverse Characters?,Flawed Characters?,Star Rating,Review,Content Warnings,Content Warning Description,Tags,Owned?',
    'Copper Sky,Bo Second,,9780000000303,paperback,did-not-finish,2024/01/01,2024/04/02,,0,,,,,,,,2.5,,,,"beach reads",No',
    'Quiet Tides,Cy Third,,9780000000404,ebook,read,2023/01/01,2023/06/09,"2023/05/01-2023/06/09, 2022/01/03-2022/01/20",2,,,,,,,,4.25,Good.,,,,Yes'
  ].join('\n')
  let brass: string
  let copper: string

  beforeAll(async () => {
    brass = (await bookWith('Brass Horizon', 'Ada Example', { isbn: '9780000000101' })).workId
    copper = (await bookWith('Copper Sky', 'Bo Second')).workId
  })

  it('reads both formats', () => {
    const g = readHistoryCsv(goodreads)
    expect(g.format).toBe('goodreads')
    expect(g.rows[0]).toMatchObject({ externalId: '11', title: 'Brass Horizon', isbns: ['9780000000101', '0000000001'], history: { status: 'finished', rating: 4, favourite: true, shelves: ['sci-fi'] } })
    expect(g.rows[0].history.reads).toEqual([{ outcome: 'finished' }, { outcome: 'finished', finishedAt: '2024-03-09' }])
    const s = readHistoryCsv(storygraph)
    expect(s.format).toBe('storygraph')
    expect(s.rows[1].history).toMatchObject({ status: 'finished', rating: 4.25, reads: [{ outcome: 'finished', startedAt: '2023-05-01', finishedAt: '2023-06-09' }, { outcome: 'finished', startedAt: '2022-01-03', finishedAt: '2022-01-20' }] })
    expect(() => readHistoryCsv('a,b\n1,2')).toThrow(/Goodreads or StoryGraph/)
  })

  it('imports a Goodreads export: matched books, shelves, and the rest kept for later', async () => {
    const res = await request(app).post('/api/v2/history/import').set(me.auth).set('Content-Type', 'text/csv').send(goodreads)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ format: 'goodreads', books: 2, matched: 1, pending: 1, shelves: ['sci-fi'] })
    const st = await WorkUserState.findOne({ where: { userId: me.id, workId: brass } })
    expect(st!.get('rating')).toBe(4)
    expect(st!.get('favourite')).toBe(true)
    expect(st!.get('review')).toBe('Loved it, truly.')
    expect(await Read.count({ where: { userId: me.id, workId: brass, source: 'csv-goodreads' } })).toBe(2)
    expect(await ReadingShelf.count({ where: { userId: me.id, name: 'sci fi' } })).toBe(1)
    // Importing the same file again changes nothing.
    await request(app).post('/api/v2/history/import').set(me.auth).set('Content-Type', 'text/csv').send(goodreads)
    expect(await Read.count({ where: { userId: me.id, workId: brass, source: 'csv-goodreads' } })).toBe(2)
    const pending = await request(app).get('/api/v2/history/pending').set(me.auth)
    expect(pending.body.pending.map((p: { title: string }) => p.title)).toContain('Not Here Yet')
  })

  it('applies kept history when the book arrives', async () => {
    const arrived = await bookWith('Not Here Yet', 'Some Author', { isbn: '9780000000202' })
    const res = await request(app).post('/api/v2/history/pending/apply').set(me.auth)
    expect(res.body.applied).toBeGreaterThanOrEqual(1)
    expect((await WorkUserState.findOne({ where: { userId: me.id, workId: arrived.workId } }))!.get('status')).toBe('want')
  })

  it('imports a StoryGraph export, keeping ratings already set unless asked', async () => {
    await WorkUserState.create({ userId: me.id, workId: copper, rating: 3 })
    const res = await request(app).post('/api/v2/history/import').set(me.auth).send({ csv: storygraph })
    expect(res.body).toMatchObject({ format: 'storygraph', matched: 1, pending: 1 })
    const st = await WorkUserState.findOne({ where: { userId: me.id, workId: copper } })
    expect(st!.get('status')).toBe('dnf')
    expect(st!.get('rating')).toBe(3)
    await request(app).post('/api/v2/history/import?overwrite=1').set(me.auth).send({ csv: storygraph })
    expect((await WorkUserState.findOne({ where: { userId: me.id, workId: copper } }))!.get('rating')).toBe(2.5)
  })
})

