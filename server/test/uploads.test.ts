import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { INBOX_SCAN_JOB, INBOX_SETTING } from '../src/housekeeping/inbox.js'
import { safeName, tidyUploads } from '../src/housekeeping/uploads.js'
import { JobQueue } from '../src/jobs/queue.js'
import { pathHash } from '../src/library/paths.js'
import { ActivityEvent, InboxItem, Job, Setting, Upload, User } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let db: Sequelize
let app: ReturnType<typeof createApp>
let inbox: string
let admin: Awaited<ReturnType<typeof userWithToken>>
let member: Awaited<ReturnType<typeof userWithToken>>
const v2 = '/api/v2'
const zip = (n = 100) => Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(n - 4, 1)])

beforeAll(async () => {
  db = await freshDatabase()
  const queue = new JobQueue()
  queue.define(INBOX_SCAN_JOB, { stages: [{ name: 'scan', async run() {} }] })
  app = createApp(db, { queue })
  admin = await userWithToken('keeper')
  member = await userWithToken('member', 'user')
})
beforeEach(async () => {
  inbox = tempDir('inbox')
  await Setting.upsert({ key: INBOX_SETTING, value: inbox })
  await Setting.destroy({ where: { key: 'uploads' } })
  await Upload.destroy({ where: {} })
  await Job.destroy({ where: {} })
})
afterAll(() => db.close())

type Auth = Record<string, string>
const start = (body: object, auth: Auth = admin.auth) => request(app).post(`${v2}/uploads`).set(auth).send(body)
const part = (id: string, offset: number, data: Buffer, auth: Auth = admin.auth) => request(app).put(`${v2}/uploads/${id}?offset=${offset}`).set(auth).set('Content-Type', 'application/octet-stream').send(data)
const finish = (ids: string[], auth: Auth = admin.auth) => request(app).post(`${v2}/uploads/finish`).set(auth).send({ ids })
const visible = () => readdirSync(inbox).filter((n) => !n.startsWith('.')).sort()
const parts = () => (existsSync(path.join(inbox, '.biblionox-uploads')) ? readdirSync(path.join(inbox, '.biblionox-uploads')) : [])

async function send(name: string, data: Buffer, extra: object = {}, auth: Auth = admin.auth) {
  const { body } = await start({ name, size: data.length, ...extra }, auth).expect(200)
  await part(body.id, 0, data, auth).expect(200)
  return body.id as string
}

describe('adding books from the browser', () => {
  it('takes a file in parts, goes on after a break, and puts it in the inbox whole', async () => {
    const data = zip(1000)
    const first = (await start({ name: 'Quiet Harbor.epub', size: 1000, modified: 5 }).expect(200)).body
    expect(first.received).toBe(0)
    await part(first.id, 0, data.subarray(0, 400)).expect(200)
    // The same part again, as after a lost answer: refused, with the place to go on from.
    expect((await part(first.id, 0, data.subarray(0, 400)).expect(409)).body.received).toBe(400)
    await part(first.id, 600, data.subarray(600)).expect(409)
    expect((await finish([first.id])).status).toBe(409)
    expect(visible()).toEqual([])
    // Another file of that name and size isn't taken for this one.
    expect((await start({ name: 'Quiet Harbor.epub', size: 1000, modified: 6 })).body.id).not.toBe(first.id)
    const again = (await start({ name: 'Quiet Harbor.epub', size: 1000, modified: 5 })).body
    expect(again).toMatchObject({ id: first.id, received: 400 })
    expect((await request(app).get(`${v2}/uploads`).set(admin.auth)).body.unfinished).toHaveLength(2)
    await part(first.id, 400, data.subarray(400)).expect(200)
    expect((await part(first.id, 1000, Buffer.from('more'))).status).toBe(400)
    expect((await finish([first.id]).expect(200)).body.added).toEqual(['Quiet Harbor.epub'])
    expect(readFileSync(path.join(inbox, 'Quiet Harbor.epub')).equals(data)).toBe(true)
    expect(await Job.count({ where: { type: INBOX_SCAN_JOB } })).toBe(1)
    expect((await ActivityEvent.findOne({ where: { action: 'Added files to the inbox' } }))!.get('summary')).toBe('Quiet Harbor.epub')
    // Asked twice, nothing more happens.
    expect((await finish([first.id]).expect(200)).body.added).toEqual([])
    expect(visible()).toEqual(['Quiet Harbor.epub'])
  })

  it('never writes over a file, and avoids names the inbox has seen before', async () => {
    writeFileSync(path.join(inbox, 'Book.epub'), 'already here')
    await InboxItem.create({ path: path.join(inbox, 'Book (2).epub'), pathHash: pathHash(path.join(inbox, 'Book (2).epub')), status: 'accepted', format: 'ebook', detected: {}, candidates: [], size: 1 })
    expect((await finish([await send('Book.epub', zip())])).body.added).toEqual(['Book (3).epub'])
    expect(readFileSync(path.join(inbox, 'Book.epub'), 'utf8')).toBe('already here')
  })

  it('puts the tracks of an audiobook in one folder, all at once', async () => {
    mkdirSync(path.join(inbox, 'Long Walk'))
    writeFileSync(path.join(inbox, 'Long Walk', 'mine.mp3'), 'mine')
    const a = await send('01.mp3', Buffer.from('one'), { folder: 'Long Walk' })
    const b = await send('02.mp3', Buffer.from('two'), { folder: 'Long Walk' })
    const lone = await send('x.epub', zip())
    expect((await finish([a, lone])).status).toBe(400)
    expect((await finish([a, b]).expect(200)).body.added).toEqual(['Long Walk (2)'])
    expect(readdirSync(path.join(inbox, 'Long Walk (2)')).sort()).toEqual(['01.mp3', '02.mp3'])
    expect(readdirSync(path.join(inbox, 'Long Walk'))).toEqual(['mine.mp3'])
  })

  it('refuses names that lead elsewhere', async () => {
    for (const name of ['../up.epub', 'a/b.epub', 'a\\b.epub', '..', '.epub', '.hidden.epub', '', 'nul.epub', `${'x'.repeat(300)}.epub`, 'a\0.epub']) {
      expect((await start({ name, size: 10 })).status, JSON.stringify(name)).toBe(400)
    }
    for (const folder of ['..', '../x', '/etc', 'C:\\x', '.biblionox-uploads', '. .']) expect((await start({ name: 'a.mp3', folder, size: 10 })).status, folder).toBe(400)
    expect(safeName('Title: A "Story"?.epub', false)).toBe('Title_ A _Story__.epub')
    expect(safeName('Folder. ', true)).toBe('Folder')
    // An id is never used as a path either.
    expect((await part('..%2F..%2Fx', 0, zip())).status).toBe(404)
  })

  it('takes only book files, really of that kind, up to the biggest size', async () => {
    for (const name of ['setup.exe', 'page.php', 'cover.jpg', 'book.epub.exe', 'noending']) expect((await start({ name, size: 10 })).status, name).toBe(400)
    expect((await start({ name: 'a.epub', size: 0 })).status).toBe(400)
    await request(app).put(`${v2}/admin/uploads`).set(admin.auth).send({ maxSizeMb: 1 }).expect(200)
    expect((await start({ name: 'a.epub', size: 1024 * 1024 + 1 })).status).toBe(413)
    expect((await request(app).put(`${v2}/admin/uploads`).set(admin.auth).send({ maxSizeMb: 0 })).status).toBe(400)
    const fake = await finish([await send('page.epub', Buffer.from('<html>hello</html>'))])
    expect(fake.status).toBe(400)
    expect(fake.body.error).toMatch(/something else/)
    expect((await finish([await send('tool.mp3', Buffer.from('MZ\x90'))])).status).toBe(400)
    // Documents too: a program called .txt, and a Word file that is no such thing.
    expect((await finish([await send('notes.txt', Buffer.from('MZ\x90\0\x03\0'))])).status).toBe(400)
    expect((await finish([await send('essay.docx', Buffer.from('hello'))])).status).toBe(400)
    expect((await finish([await send('essay.rtf', Buffer.from('hello'))])).status).toBe(400)
    // A comic with the wrong one of the comic endings is fine.
    expect((await finish([await send('misnamed.cbr', zip())])).status).toBe(200)
    expect(visible()).toEqual(['misnamed.cbr'])
    expect(parts()).toEqual([])
  })

  it('is for admins, and for members once an admin allows it', async () => {
    const guest = await userWithToken('guest1', 'guest')
    const get = async (auth: Auth) => (await request(app).get(`${v2}/uploads`).set(auth)).body
    expect((await start({ name: 'a.epub', size: 100 }, member.auth)).status).toBe(403)
    expect(await get(member.auth)).toEqual({ allowed: false })
    await request(app).put(`${v2}/admin/uploads`).set(member.auth).send({ members: true }).expect(403)
    await request(app).put(`${v2}/admin/uploads`).set(admin.auth).send({ members: true }).expect(200)
    expect(await get(member.auth)).toMatchObject({ allowed: true, ready: true })
    expect((await start({ name: 'a.epub', size: 100 }, guest.auth)).status).toBe(403)
    expect((await request(app).post(`${v2}/uploads`).send({ name: 'a.epub', size: 100 })).status).toBe(401)

    // Nobody touches another person's upload, admins included.
    const id = await send('mine.epub', zip(), {}, member.auth)
    expect((await part(id, 100, zip())).status).toBe(404)
    expect((await finish([id])).status).toBe(404)
    expect((await request(app).delete(`${v2}/uploads/${id}`).set(admin.auth)).status).toBe(404)
    // Turned off half-way: the rest is refused.
    await User.update({ kidsMode: true }, { where: { id: member.id } })
    expect((await finish([id], member.auth)).status).toBe(403)
    await User.update({ kidsMode: false }, { where: { id: member.id } })
    await request(app).delete(`${v2}/uploads/${id}`).set(member.auth).expect(204)
    expect(parts()).toEqual([])
  })

  it('says what is missing without an inbox folder, and clears what was left behind', async () => {
    const id = await send('left.epub', zip())
    await tidyUploads()
    expect(parts()).toEqual([`${id}.part`])
    // Eight days later nobody has gone on with it.
    await tidyUploads(Date.now() + 8 * 86_400_000)
    expect(parts()).toEqual([])
    expect(await Upload.count()).toBe(0)
    await Setting.upsert({ key: INBOX_SETTING, value: '' })
    expect((await request(app).get(`${v2}/uploads`).set(admin.auth)).body).toMatchObject({ allowed: true, ready: false })
    expect((await start({ name: 'a.epub', size: 100 })).body.error).toMatch(/No inbox folder/)
  })

  it('refuses an upload folder that is a link to somewhere else', async (ctx) => {
    const elsewhere = tempDir('elsewhere')
    try {
      symlinkSync(elsewhere, path.join(inbox, '.biblionox-uploads'), 'junction')
    } catch {
      ctx.skip()
    }
    expect(statSync(path.join(inbox, '.biblionox-uploads')).isDirectory()).toBe(true)
    expect((await start({ name: 'a.epub', size: 100 })).status).toBe(409)
    expect(readdirSync(elsewhere)).toEqual([])
  })
})
