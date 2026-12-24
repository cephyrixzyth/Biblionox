import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { newApiKey } from '../src/auth/index.js'
import { addWork } from '../src/library/catalog.js'
import { recordProgress } from '../src/library/progress.js'
import { ApiKey, BookRequest, Holding, Library, ReadingShelf, ReadingShelfItem, User, UserLibraryGrant, WorkUserState } from '../src/model/index.js'
import { resetOutsideSettingsCache } from '../src/outside/settings.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

// The server for AI assistants, driven by the protocol's own client library.
const dir = tempDir('outside-assistants')
let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let server: Server
let url = ''
let admin: Awaited<ReturnType<typeof userWithToken>>
const works: Record<string, string> = {}
const clients: Client[] = []

async function keyFor(userId: string, readOnly = false) {
  const made = newApiKey()
  await ApiKey.create({ userId, name: 'assistant', prefix: made.prefix, keyHash: made.keyHash, readOnly })
  return made.key
}

async function connect(key: string) {
  const client = new Client({ name: 'test-assistant', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }))
  clients.push(client)
  return client
}

/** Calls a tool and gives back what it answered, or throws what it said went wrong. */
async function call<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await client.callTool({ name, arguments: args })
  const text = (res.content as { type: string; text: string }[])[0].text
  if (res.isError) throw new Error(text)
  expect(JSON.parse(text)).toEqual(res.structuredContent)
  return res.structuredContent as T
}

beforeAll(async () => {
  sequelize = await freshDatabase()
  resetOutsideSettingsCache()
  app = createApp(sequelize)
  server = createServer(app)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
  admin = await userWithToken('boss')
  const booksId = (await Library.create({ name: 'Books', type: 'books', folders: [dir] })).get('id') as string
  const studyId = (await Library.create({ name: 'Study', type: 'books', folders: [dir] })).get('id') as string
  const book = async (title: string, libraryId: string, extra: { author?: string; series?: string; position?: string; format?: 'ebook' | 'audiobook' } = {}) => {
    const w = await addWork(sequelize, {
      title,
      description: `About ${title}.`,
      contributors: [{ name: extra.author ?? 'Ada Example', role: 'author' }],
      series: extra.series ? [{ name: extra.series, position: extra.position }] : [],
      editions: [{ format: extra.format ?? 'ebook', publisher: 'Test Press', holdings: [{ kind: 'local', libraryId, files: [{ path: path.join(dir, `${title}.epub`) }] }] }]
    })
    works[title] = w.get('id') as string
  }
  await book('Quiet Harbor', booksId, { series: 'Harbor Cycle', position: '1' })
  await book('Brass Horizon', booksId, { series: 'Harbor Cycle', position: '2' })
  await book('Spoken Tide', booksId, { format: 'audiobook', author: 'Bo Sample' })
  await book('Study Notes', studyId, { author: 'Bo Sample' })
  const holding = await Holding.findOne({ include: [{ association: 'edition', where: { workId: works['Quiet Harbor'] } }] })
  await recordProgress({ userId: admin.id, holdingId: holding!.get('id') as string, fraction: 0.4 })
})
afterAll(async () => {
  for (const c of clients) await c.close().catch(() => undefined)
  await new Promise((r) => server.close(r))
  await sequelize.close()
})

describe('connecting', () => {
  it('needs an API key and says who it is', async () => {
    const none = await request(app).post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    expect(none.status).toBe(401)
    expect(none.headers['www-authenticate']).toMatch(/^Bearer resource_metadata="http.*oauth-protected-resource\/mcp"/)
    expect((await request(app).post('/mcp').set('Authorization', 'Bearer bnx_000000000000_wrong').send({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401)
    const client = await connect(await keyFor(admin.id))
    expect(client.getServerVersion()).toMatchObject({ name: 'biblionox' })
    expect(client.getInstructions()).toContain("boss's Biblionox library")
    await client.ping()
  })

  it('answers the plain protocol: versions, notifications, unknown methods and other verbs', async () => {
    const key = await keyFor(admin.id)
    const post = (body: unknown) => request(app).post('/mcp').set('Authorization', `Bearer ${key}`).send(body as object)
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })).body.result.protocolVersion).toBe('2025-03-26')
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).body.result.protocolVersion).toMatch(/^20\d\d-/)
    expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202)
    expect((await post({ jsonrpc: '2.0', id: 7, method: 'resources/list' })).body).toMatchObject({ id: 7, error: { code: -32601 } })
    expect((await post({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'no_such_tool' } })).body.error.code).toBe(-32602)
    const batch = await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'ping' }])
    expect(batch.body.map((m: { id: number }) => m.id)).toEqual([1, 2])
    expect((await request(app).get('/mcp').set('Authorization', `Bearer ${key}`)).status).toBe(405)
    expect((await request(app).delete('/mcp').set('Authorization', `Bearer ${key}`)).status).toBe(405)
  })
})

describe('tools', () => {
  let client: Client
  beforeAll(async () => {
    client = await connect(await keyFor(admin.id))
  })

  it('lists tools with schemas and says which only read', async () => {
    const { tools } = await client.listTools()
    const names = tools.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['search_library', 'list_books', 'get_book', 'continue_reading', 'update_my_book', 'request_book']))
    for (const t of tools) {
      expect(t.description!.length).toBeGreaterThan(20)
      expect(t.inputSchema.type).toBe('object')
    }
    expect(tools.find((t) => t.name === 'list_books')!.annotations).toMatchObject({ readOnlyHint: true })
    expect(tools.find((t) => t.name === 'update_my_book')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false })
  })

  it('finds, lists and describes books', async () => {
    const found = await call<{ totalBooks: number; books: { title: string }[]; series: { name: string }[] }>(client, 'search_library', { query: 'harbor' })
    // Books in a series with the word count too.
    expect(found.books.map((b) => b.title).sort()).toEqual(['Brass Horizon', 'Quiet Harbor'])
    expect(found.series.map((s) => s.name)).toEqual(['Harbor Cycle'])
    const audio = await call<{ total: number; books: { title: string; authors: string[] }[] }>(client, 'list_books', { format: 'audiobook' })
    expect(audio).toMatchObject({ total: 1, books: [{ title: 'Spoken Tide', authors: ['Bo Sample'], status: 'unread' }] })
    const reading = await call<{ books: Record<string, unknown>[] }>(client, 'list_books', { status: 'reading' })
    expect(reading.books).toMatchObject([{ title: 'Quiet Harbor', progressPercent: 40, status: 'reading', series: [{ name: 'Harbor Cycle', number: '1' }] }])
    expect((await call<{ books: { title: string }[] }>(client, 'continue_reading')).books.map((b) => b.title)).toEqual(['Quiet Harbor'])
    const one = await call<Record<string, unknown>>(client, 'get_book', { bookId: works['Quiet Harbor'] })
    expect(one).toMatchObject({ title: 'Quiet Harbor', description: 'About Quiet Harbor.', editions: [{ format: 'ebook', publisher: 'Test Press', copies: [{ kind: 'local', files: 1 }] }] })
    // Where files are kept on the server is nobody's business.
    expect(JSON.stringify(one)).not.toContain(dir)
    const series = await call<{ series: { id: string; name: string; books: number }[] }>(client, 'list_series')
    expect(series.series).toMatchObject([{ name: 'Harbor Cycle', books: 2 }])
    const inOrder = await call<{ books: { title: string }[] }>(client, 'get_series', { seriesId: series.series[0].id })
    expect(inOrder.books.map((b) => b.title)).toEqual(['Quiet Harbor', 'Brass Horizon'])
    expect((await call<{ authors: { name: string }[] }>(client, 'list_authors', { name: 'bo' })).authors.map((a) => a.name)).toEqual(['Bo Sample'])
    expect((await call<{ libraries: { name: string }[] }>(client, 'list_libraries')).libraries.map((l) => l.name).sort()).toEqual(['Books', 'Study'])
    expect(await call(client, 'reading_stats', { days: 7, timeZone: 'Europe/Madrid' })).toMatchObject({ timeZone: 'Europe/Madrid', totals: expect.any(Object), goals: expect.any(Array) })
    expect(await call(client, 'list_highlights')).toEqual({ highlights: [] })
    expect(await call(client, 'upcoming_releases')).toEqual({ releases: [] })
  })

  it('keeps the reading journal and shelves', async () => {
    await call(client, 'update_my_book', { bookId: works['Brass Horizon'], status: 'finished', rating: 4.5, favourite: true })
    expect((await WorkUserState.findOne({ where: { userId: admin.id, workId: works['Brass Horizon'] } }))!.get()).toMatchObject({ status: 'finished', rating: 4.5, favourite: true })
    expect((await call<{ books: { title: string }[] }>(client, 'list_books', { minRating: 4 })).books.map((b) => b.title)).toEqual(['Brass Horizon'])
    await expect(call(client, 'update_my_book', { bookId: works['Brass Horizon'], rating: 9 })).rejects.toThrow(/rating must be/)
    await expect(call(client, 'update_my_book', { bookId: works['Brass Horizon'] })).rejects.toThrow(/Give a status/)
    await expect(call(client, 'get_book', {})).rejects.toThrow('bookId is needed')
    const shelf = await ReadingShelf.create({ userId: admin.id, name: 'Beach', kind: 'manual' })
    await call(client, 'add_to_shelf', { shelfId: shelf.get('id'), bookId: works['Spoken Tide'] })
    expect((await call<{ shelves: Record<string, unknown>[] }>(client, 'list_shelves')).shelves).toMatchObject([{ name: 'Beach', books: 1 }])
    expect((await call<{ books: { title: string }[] }>(client, 'get_shelf', { shelfId: shelf.get('id') })).books.map((b) => b.title)).toEqual(['Spoken Tide'])
    await call(client, 'remove_from_shelf', { shelfId: shelf.get('id'), bookId: works['Spoken Tide'] })
    expect(await ReadingShelfItem.count()).toBe(0)
  })

  it('asks for a book through the usual request rules', async () => {
    const asked = await call(client, 'request_book', { title: 'Lantern Street', author: 'Ada Example', format: 'ebook' })
    expect(asked).toMatchObject({ title: 'Lantern Street', status: 'approved' })
    expect((await call<{ requests: { title: string }[] }>(client, 'list_requests')).requests.map((r) => r.title)).toEqual(['Lantern Street'])
    const guest = await connect(await keyFor((await User.create({ username: 'visitor', role: 'guest' })).get('id') as string))
    await expect(call(guest, 'request_book', { title: 'Anything', format: 'ebook' })).rejects.toThrow('Guests cannot make requests')
    expect(await BookRequest.count()).toBe(1)
  })
})

describe('what each sign-in may see and do', () => {
  it('shows a limited account only its own libraries', async () => {
    const u = await User.create({ username: 'limited', role: 'user', allLibraries: false })
    const booksId = (await Library.findOne({ where: { name: 'Books' } }))!.get('id')
    await UserLibraryGrant.create({ userId: u.get('id'), libraryId: booksId })
    const client = await connect(await keyFor(u.get('id') as string))
    expect((await call<{ libraries: { name: string }[] }>(client, 'list_libraries')).libraries.map((l) => l.name)).toEqual(['Books'])
    expect((await call<{ total: number }>(client, 'list_books')).total).toBe(3)
    expect((await call<{ books: unknown[] }>(client, 'search_library', { query: 'study' })).books).toEqual([])
    await expect(call(client, 'get_book', { bookId: works['Study Notes'] })).rejects.toThrow('Not found')
    await expect(call(client, 'update_my_book', { bookId: works['Study Notes'], favourite: true })).rejects.toThrow('Not found')
    // Someone else's journal stays theirs.
    expect((await call<Record<string, unknown>>(client, 'get_book', { bookId: works['Brass Horizon'] })).rating).toBeUndefined()
  })

  it('gives a read-only key only the tools that read', async () => {
    const client = await connect(await keyFor(admin.id, true))
    expect(client.getInstructions()).toContain('can only read')
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).toContain('list_books')
    for (const name of ['update_my_book', 'add_to_shelf', 'remove_from_shelf', 'request_book']) expect(names).not.toContain(name)
    expect((await call<{ total: number }>(client, 'list_books')).total).toBe(4)
    await expect(call(client, 'update_my_book', { bookId: works['Quiet Harbor'], favourite: true })).rejects.toThrow('This API key can only read')
    expect(await WorkUserState.count({ where: { workId: works['Quiet Harbor'] } })).toBe(0)
  })

  it('stops working when the key is revoked or the way in is turned off', async () => {
    const key = await keyFor(admin.id)
    const client = await connect(key)
    await ApiKey.update({ revokedAt: new Date() }, { where: { prefix: key.split('_')[1] } })
    await expect(client.listTools()).rejects.toThrow()
    await request(app).put('/api/v2/admin/outside').set(admin.auth).send({ assistants: false })
    const other = await keyFor(admin.id)
    expect((await request(app).post('/mcp').set('Authorization', `Bearer ${other}`).send({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(404)
    await request(app).put('/api/v2/admin/outside').set(admin.auth).send({ assistants: true })
    expect((await request(app).post('/mcp').set('Authorization', `Bearer ${other}`).send({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200)
  })
})
