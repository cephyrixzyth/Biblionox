import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHmac } from 'node:crypto'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { Notification, NotificationChannel, PushDevice } from '../src/model/index.js'
import { configureNotifications, defineNotifyJobs, publish, watchFailedJobs } from '../src/notify/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const queue = new JobQueue({ concurrency: 1 })
defineNotifyJobs(queue)
configureNotifications({ queue })
const app = createApp(sequelize, { queue })

interface Hit {
  path: string
  headers: IncomingMessage['headers']
  body: string
}
const hits: Hit[] = []
let pushAnswer: (body: unknown[]) => unknown = (b) => ({ data: b.map(() => ({ status: 'ok', id: 'x' })) })
let server: Server
let base = ''

let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      hits.push({ path: req.url ?? '', headers: req.headers, body })
      if (req.url === '/push') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(pushAnswer(JSON.parse(body))))
      if (req.url === '/broken') return void res.writeHead(500).end()
      res.writeHead(200).end('{}')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.EXPO_PUSH_URL = `${base}/push`
  process.env.PUBLIC_URL = 'https://books.example'
  admin = await userWithToken('admin', 'admin')
  reader = await userWithToken('reader', 'user')
})
afterEach(() => {
  hits.length = 0
})
afterAll(async () => {
  delete process.env.EXPO_PUSH_URL
  delete process.env.PUBLIC_URL
  server.close()
  await sequelize.close()
})

const as = (u: { auth: Record<string, string> }) => ({
  get: (p: string) => request(app).get(p).set(u.auth),
  post: (p: string, b?: object) => request(app).post(p).set(u.auth).send(b ?? {}),
  put: (p: string, b?: object) => request(app).put(p).set(u.auth).send(b ?? {}),
  del: (p: string) => request(app).delete(p).set(u.auth)
})

describe('the notification list', () => {
  it('sends admin events to admins only and personal events to that person', async () => {
    await publish({ event: 'request.new', title: 'New book request', body: 'reader asked for Dune' })
    await publish({ event: 'request.declined', title: 'Declined', userIds: [reader.id], link: '#/requests' })
    const mine = (await as(reader).get('/api/v2/notifications')).body
    expect(mine.notifications.map((n: { title: string }) => n.title)).toEqual(['Declined'])
    expect(mine.unread).toBe(1)
    const theirs = (await as(admin).get('/api/v2/notifications')).body
    expect(theirs.notifications.map((n: { title: string }) => n.title)).toEqual(['New book request'])
  })

  it('sends "everyone" events to every user', async () => {
    await publish({ event: 'library.added', title: 'New book added' })
    expect(await Notification.count({ where: { event: 'library.added' } })).toBe(2)
  })

  it('marks read and clears', async () => {
    const list = (await as(reader).get('/api/v2/notifications')).body.notifications
    const r = await as(reader).post('/api/v2/notifications/read', { ids: [list[0].id] })
    expect(r.body.unread).toBe(list.length - 1)
    await as(reader).post('/api/v2/notifications/read')
    expect((await as(reader).get('/api/v2/notifications?unread=1')).body.notifications).toEqual([])
    await as(reader).del('/api/v2/notifications').expect(204)
    expect((await as(reader).get('/api/v2/notifications')).body.notifications).toEqual([])
  })

  it('follows each person’s choices', async () => {
    const s = (await as(reader).get('/api/v2/notifications/settings')).body
    // People who aren't admins don't see admin events.
    expect(s.events.map((e: { event: string }) => e.event)).not.toContain('job.failed')
    expect(s.events.find((e: { event: string }) => e.event === 'library.added')).toMatchObject({ inApp: true, push: false })
    await as(reader).put('/api/v2/notifications/settings', { events: { inApp: { 'library.added': false, 'job.failed': true } } }).expect(200)
    await publish({ event: 'library.added', title: 'Another book' })
    expect(await Notification.count({ where: { userId: reader.id, event: 'library.added' } })).toBe(0)
    expect(await Notification.count({ where: { userId: admin.id, title: 'Another book' } })).toBe(1)
    const after = (await as(reader).get('/api/v2/notifications/settings')).body
    expect(after.events.find((e: { event: string }) => e.event === 'library.added').inApp).toBe(false)
  })
})

describe('channels', () => {
  it('only admins may add outside services unless the admin allows it', async () => {
    const kinds = (await as(reader).get('/api/v2/notifications/settings')).body.channelKinds.map((k: { kind: string }) => k.kind)
    expect(kinds).not.toContain('webhook')
    expect((await as(reader).post('/api/v2/notifications/channels', { kind: 'webhook', config: { url: `${base}/hook` } })).status).toBe(403)
    expect((await as(reader).put('/api/v2/notifications/settings', { admin: { userChannels: true } })).status).toBe(403)
    await as(admin).put('/api/v2/notifications/settings', { admin: { userChannels: true } }).expect(200)
    const res = await as(reader).post('/api/v2/notifications/channels', { kind: 'ntfy', config: { server: base, topic: 'reader-books' } })
    expect(res.status).toBe(201)
    await as(admin).put('/api/v2/notifications/settings', { admin: { userChannels: false } }).expect(200)
    // Already made channels can still be renamed or switched off, not repointed.
    expect((await as(reader).put(`/api/v2/notifications/channels/${res.body.id}`, { config: { server: base, topic: 'other' } })).status).toBe(403)
    expect((await as(reader).put(`/api/v2/notifications/channels/${res.body.id}`, { enabled: false })).status).toBe(200)
    await as(reader).del(`/api/v2/notifications/channels/${res.body.id}`).expect(204)
  })

  it('checks settings and hides secrets', async () => {
    expect((await as(admin).post('/api/v2/notifications/channels', { kind: 'webhook', config: { url: 'ftp://x' } })).status).toBe(400)
    expect((await as(admin).post('/api/v2/notifications/channels', { kind: 'gotify', config: { server: base } })).status).toBe(400)
    const res = await as(admin).post('/api/v2/notifications/channels', { kind: 'webhook', name: 'Home hook', config: { url: `${base}/hook`, secret: 's3cret' }, events: ['job.failed', 'nonsense'] })
    expect(res.status).toBe(201)
    expect(res.body.config).toEqual({ url: '••••••••', secret: '••••••••' })
    expect(res.body.events).toEqual(['job.failed'])
    const stored = await NotificationChannel.findByPk(res.body.id)
    expect(JSON.stringify(stored!.get('config'))).not.toContain('s3cret')
    // Sending the mask back keeps the secret.
    await as(admin).put(`/api/v2/notifications/channels/${res.body.id}`, { config: { url: '••••••••', secret: '••••••••' } }).expect(200)
    await as(admin).post(`/api/v2/notifications/channels/${res.body.id}/test`).expect(200)
    const sent = hits.find((h) => h.path === '/hook')!
    expect(sent.headers['x-biblionox-signature']).toBe(`sha256=${createHmac('sha256', 's3cret').update(sent.body).digest('hex')}`)
    expect(JSON.parse(sent.body)).toMatchObject({ event: 'test', title: 'Test notification' })
    await stored!.destroy()
  })

  it('sends each kind in the shape its service expects, only for chosen events', async () => {
    const add = (kind: string, config: object, events?: string[]) => as(admin).post('/api/v2/notifications/channels', { kind, config, events }).expect(201)
    await add('ntfy', { server: base, topic: 'books', token: 'tk' })
    await add('apprise', { url: `${base}/apprise`, key: 'family' })
    await add('discord', { url: `${base}/discord` })
    await add('gotify', { server: `${base}/gotify`, token: 'gt' })
    await add('webhook', { url: `${base}/only-requests` }, ['request.new'])
    await publish({ event: 'job.failed', title: 'A scan job failed', body: 'disk full', level: 'error', link: '#/admin' })
    await queue.drain()
    const byPath = Object.fromEntries(hits.map((h) => [h.path, h]))
    expect(JSON.parse(byPath['/'].body)).toMatchObject({ topic: 'books', title: 'A scan job failed', message: 'disk full', priority: 5, click: 'https://books.example/#/admin' })
    expect(byPath['/'].headers.authorization).toBe('Bearer tk')
    expect(JSON.parse(byPath['/apprise/notify/family'].body)).toMatchObject({ title: 'A scan job failed', body: 'disk full', type: 'failure' })
    expect(JSON.parse(byPath['/discord'].body).embeds[0]).toMatchObject({ title: 'A scan job failed', description: 'disk full', url: 'https://books.example/#/admin' })
    expect(byPath['/gotify/message'].headers['x-gotify-key']).toBe('gt')
    expect(byPath['/only-requests']).toBeUndefined()
  })

  it('keeps the last error and retries a channel that fails', async () => {
    await NotificationChannel.destroy({ where: {} })
    const res = await as(admin).post('/api/v2/notifications/channels', { kind: 'webhook', config: { url: `${base}/broken` } })
    const test = await as(admin).post(`/api/v2/notifications/channels/${res.body.id}/test`)
    expect(test.status).toBe(502)
    expect(test.body.error).toMatch(/500/)
    expect((await as(admin).get('/api/v2/notifications/channels')).body.channels[0].lastError).toMatch(/500/)
    await NotificationChannel.destroy({ where: {} })
  })
})

describe('push to phones', () => {
  const token = 'ExponentPushToken[abcdefghij1234]'

  it('registers a phone and sends to it, with the unread count as the badge', async () => {
    expect((await as(reader).post('/api/v2/notifications/phones', { token: 'nope' })).status).toBe(400)
    await as(reader).post('/api/v2/notifications/phones', { token, platform: 'ios', name: 'Phone' }).expect(201)
    await publish({ event: 'request.ready', title: 'Requested book ready', body: 'Dune is here', userIds: [reader.id], link: '#/work/1' })
    await queue.drain()
    const sent = JSON.parse(hits.find((h) => h.path === '/push')!.body)
    expect(sent).toEqual([expect.objectContaining({ to: token, title: 'Requested book ready', body: 'Dune is here', data: { event: 'request.ready', link: '#/work/1' } })])
    expect(sent[0].badge).toBeGreaterThan(0)
  })

  it('sends only a plain line in private mode', async () => {
    process.env.PUSH_NOTIFICATIONS = 'private'
    await publish({ event: 'request.ready', title: 'Secret title', userIds: [reader.id] })
    await queue.drain()
    delete process.env.PUSH_NOTIFICATIONS
    const sent = JSON.parse(hits.find((h) => h.path === '/push')!.body)
    expect(sent[0].title).toBe('Biblionox')
    expect(JSON.stringify(sent)).not.toContain('Secret')
  })

  it('skips events the person turned off for push', async () => {
    await publish({ event: 'library.added', title: 'Quiet' })
    await queue.drain()
    expect(hits.filter((h) => h.path === '/push')).toHaveLength(0)
  })

  it('forgets phones the push service says are gone', async () => {
    pushAnswer = (b) => ({ data: b.map(() => ({ status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } })) })
    await publish({ event: 'test', title: 'Ping', userIds: [reader.id] })
    await queue.drain()
    expect(await PushDevice.count()).toBe(0)
  })

  it('a phone signed in as someone else moves to them', async () => {
    await as(reader).post('/api/v2/notifications/phones', { token, platform: 'android' }).expect(201)
    await as(admin).post('/api/v2/notifications/phones', { token, platform: 'android' }).expect(200)
    expect((await PushDevice.findOne())!.get('userId')).toBe(admin.id)
    await request(app).delete('/api/v2/notifications/phones').set(admin.auth).send({ token }).expect(204)
    expect(await PushDevice.count()).toBe(0)
  })
})

describe('failed jobs', () => {
  it('tell admins once a job fails for good', async () => {
    const q = new JobQueue()
    q.define('boom', { maxAttempts: 1, stages: [{ name: 'x', run: async () => Promise.reject(new Error('it broke')) }] })
    watchFailedJobs(q)
    await q.enqueue('boom')
    await q.drain()
    await new Promise((r) => setTimeout(r, 100))
    const n = await Notification.findOne({ where: { event: 'job.failed', userId: admin.id, body: 'it broke' } })
    expect(n?.get('title')).toBe('A background job failed: boom')
    expect(await Notification.count({ where: { event: 'job.failed', userId: reader.id } })).toBe(0)
  })
})
