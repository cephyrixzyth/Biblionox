import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { Server as SshServer, utils } from 'ssh2'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { defineLibraryJobs } from '../src/library/scan.js'
import { File, Library, RemoteFolder, Work } from '../src/model/index.js'
import { copyRemote, defineRemoteJobs } from '../src/remote/service.js'
import { readListing } from '../src/remote/webdav.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'
import { makeEpub } from './helpers/epub.js'

/** What is on the other computer: files by their path, folders as null. */
const there = new Map<string, { data: Buffer; mtime: number } | null>()
const epub = (title: string) => Buffer.from(makeEpub(title.replace('&', '&amp;')))
const put = (at: string, data: Buffer | string, mtime = 1_700_000_000) => {
  for (let i = at.indexOf('/', 1); i > 0; i = at.indexOf('/', i + 1)) there.set(at.slice(0, i), null)
  there.set(at, { data: Buffer.from(data), mtime })
}
const inside = (dir: string) => [...there.keys()].filter((k) => k !== dir && k.startsWith(dir === '/' ? '/' : `${dir}/`) && !k.slice(dir === '/' ? 1 : dir.length + 1).includes('/'))

const xml = (s: string) => s.replace(/&/g, '&amp;')
function dav(): Server {
  return createServer((req, res) => {
    if (req.headers.authorization !== `Basic ${Buffer.from('ana:s3a').toString('base64')}`) return void res.writeHead(401).end()
    const at = decodeURIComponent(new URL(req.url!, 'http://x').pathname).replace(/^\/dav/, '').replace(/\/$/, '')
    const entry = there.get(at)
    if (entry === undefined) return void res.writeHead(404).end()
    if (req.method === 'GET') return void (entry ? res.writeHead(200).end(entry.data) : res.writeHead(405).end())
    const one = (k: string) => {
      const e = there.get(k)
      const href = xml(`/dav${k.split('/').map(encodeURIComponent).join('/')}${e ? '' : '/'}`)
      return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${e ? `<d:resourcetype/><d:getcontentlength>${e.data.length}</d:getcontentlength><d:getlastmodified>${new Date(e.mtime * 1000).toUTCString()}</d:getlastmodified><d:getetag>"${e.mtime}-${e.data.length}"</d:getetag>` : '<d:resourcetype><d:collection/></d:resourcetype>'}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat><d:propstat><d:prop><d:quota/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>`
    }
    res.writeHead(207, { 'Content-Type': 'application/xml' }).end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${[at, ...inside(at)].map(one).join('')}</d:multistatus>`)
  })
}

function ssh(hostKey: string): SshServer {
  const { OPEN_MODE: _m, STATUS_CODE: S } = utils.sftp
  void _m
  return new SshServer({ hostKeys: [hostKey] }, (client) => {
    client.on('error', () => undefined)
    client.setNoDelay()
    client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'ana' && ctx.password === 's3a' ? ctx.accept() : ctx.reject(['password'])))
    client.on('session', (accept) =>
      accept().on('sftp', (ok) => {
        const s = ok()
        const handles: { at: string; read?: boolean }[] = []
        const attrs = (k: string) => {
          const e = there.get(k)
          return { mode: e ? 0o100644 : 0o040755, uid: 1, gid: 1, size: e?.data.length ?? 0, atime: e?.mtime ?? 0, mtime: e?.mtime ?? 0 }
        }
        const open = (id: number, at: string) => (there.has(at) ? s.handle(id, Buffer.from([handles.push({ at }) - 1])) : s.status(id, S.NO_SUCH_FILE))
        s.on('OPENDIR', (id, at) => open(id, at.replace(/(.)\/$/, '$1')))
        s.on('OPEN', (id, at) => open(id, at))
        s.on('READDIR', (id, h) => {
          const x = handles[h[0]]
          if (x.read) return void s.status(id, S.EOF)
          x.read = true
          s.name(id, inside(x.at).map((k) => ({ filename: path.posix.basename(k), longname: k, attrs: attrs(k) })))
        })
        const stat = (id: number, at: string) => (there.has(at) ? s.attrs(id, attrs(at)) : s.status(id, S.NO_SUCH_FILE))
        s.on('STAT', stat)
        s.on('LSTAT', stat)
        s.on('FSTAT', (id, h) => stat(id, handles[h[0]].at))
        s.on('READ', (id, h, from, size) => {
          const { data } = there.get(handles[h[0]].at)!
          if (from >= data.length) return void s.status(id, S.EOF)
          s.data(id, data.subarray(from, from + size))
        })
        s.on('CLOSE', (id) => s.status(id, S.OK))
      })
    )
  })
}
const newKey = () => generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } }).privateKey

describe('WebDAV listings', () => {
  it('reads what different servers send', () => {
    const l = readListing('<D:multistatus xmlns:D="DAV:"><D:response><D:href>http://nas.example/books/A%20b/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response><D:response><D:href>/books/c%26d.epub</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>12</D:getcontentlength></D:prop></D:propstat></D:response></D:multistatus>', 'http://nas.example/books/')
    expect(l.map((e) => [e.at, e.folder, e.size])).toEqual([['/books/A b/', true, 0], ['/books/c&d.epub', false, 12]])
    expect(readListing('<multistatus xmlns="DAV:"/>', 'http://x/')).toEqual([])
    expect(() => readListing('<html/>', 'http://x/')).toThrow('no WebDAV folder')
  })
})

describe.each(['webdav', 'sftp'] as const)('a folder over %s', (kind) => {
  let app: ReturnType<typeof createApp>
  let queue: JobQueue
  let admin: Record<string, string>
  let libraryId = ''
  let url = ''
  let id = ''
  let copies = ''
  const http = dav()
  let sshd = ssh(newKey())
  const conns = new Set<{ end(): void }>()
  const listen = (s: { listen(port: number, host: string, done: () => void): unknown; address(): unknown }, port = 0) => new Promise<number>((done) => s.listen(port, '127.0.0.1', () => done((s.address() as AddressInfo).port)))
  const make = (body: object, as = admin) => request(app).post('/api/v2/admin/remote-folders').set(as).send({ kind, url, username: 'ana', password: 's3a', libraryId, folder: copies, ...body })
  const shown = async () => (await request(app).get('/api/v2/admin/remote-folders').set(admin)).body.folders[0]
  const again = async () => {
    await request(app).post(`/api/v2/admin/remote-folders/${id}/copy`).set(admin).expect(202)
    await queue.drain()
    return (await shown()).report
  }

  beforeAll(async () => {
    there.clear()
    there.set('', null)
    put('/books/Ada Marsh/The Salt & Road/The Salt & Road.epub', epub('The Salt & Road'))
    put('/books/Ada Marsh/The Salt & Road/cover.jpg', 'jpg')
    put('/books/Bo Ríos/Marea/Marea.epub', epub('Marea'))
    put('/books/.trash/old.epub', 'x')
    put('/books/setup.exe', 'x')
    put('/other/private.epub', 'x')
    sshd.on('connection', (c) => conns.add(c))
    url = kind === 'webdav' ? `http://127.0.0.1:${await listen(http)}/dav/books` : `sftp://127.0.0.1:${await listen(sshd)}/books`
    copies = path.join(tempDir('remote'), 'copies')
    const db = await freshDatabase()
    queue = new JobQueue()
    defineRemoteJobs(queue)
    defineLibraryJobs(queue, db)
    app = createApp(db, { queue })
    admin = (await userWithToken('root')).auth
    libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  })
  afterAll(async () => {
    await queue.stop()
    for (const c of conns) c.end()
    http.close()
    sshd.close()
  })

  it('is looked at before it is kept', async () => {
    const ana = (await userWithToken('ana', 'user')).auth
    expect((await make({}, ana)).status).toBe(403)
    expect((await make({ password: 'no' })).body.error).toMatch(/refused the name and password/)
    expect((await make({ url: `${url}/nope` })).body.error).toMatch(/no such folder/)
    expect((await make({ url: 'ftp://x/' })).body.error).toMatch(/Give the address/)
    expect((await make({ libraryId: 'x' })).body.error).toMatch(/Choose the library/)
    const full = tempDir('full')
    writeFileSync(path.join(full, 'mine.epub'), 'x')
    expect((await make({ folder: full })).body.error).toMatch(/files in that folder already/)
    expect(await RemoteFolder.count()).toBe(0)
  })

  it('has its books copied, and they are in the library', async () => {
    const made = await make({})
    expect(made.body).toMatchObject({ kind, username: 'ana', password: '••••••••', lastError: null })
    expect(JSON.stringify(made.body)).not.toContain('s3a')
    if (kind === 'sftp') expect(made.body.hostKey).toMatch(/^SHA256:/)
    id = made.body.id
    expect((await RemoteFolder.findByPk(id))!.get('password')).not.toContain('s3a')
    await queue.drain()
    expect(await shown()).toMatchObject({ lastError: null, copying: null, report: { files: 3, copied: 3, problems: [] } })
    expect((await Work.findAll()).map((w) => w.get('title')).sort()).toEqual(['Marea', 'The Salt & Road'])
    const at = path.join(copies, 'Ada Marsh', 'The Salt & Road', 'The Salt & Road.epub')
    expect(statSync(at).mtimeMs).toBe(1_700_000_000_000)
    expect((await File.findAll()).map((f) => f.get('path'))).toContain(at)
    expect(existsSync(path.join(copies, 'setup.exe'))).toBe(false)
    expect((await Library.findByPk(libraryId))!.get('folders')).toEqual([copies])
    // The same place can't be used twice.
    expect((await make({})).body.error).toMatch(/no library uses yet/)
  })

  it('fetches only what is new or changed there, and leaves changes made here', async () => {
    const marea = path.join(copies, 'Bo Ríos', 'Marea', 'Marea.epub')
    writeFileSync(marea, 'changed here')
    rmSync(path.join(copies, 'Ada Marsh', 'The Salt & Road', 'cover.jpg'))
    expect(await again()).toMatchObject({ files: 3, copied: 0 })
    expect(readFileSync(marea, 'utf8')).toBe('changed here')
    put('/books/Bo Ríos/Marea/Marea.epub', epub('Marea alta'), 1_700_000_500)
    put('/books/Cy/New/New.epub', epub('New'))
    expect(await again()).toMatchObject({ files: 4, copied: 2 })
    expect(readFileSync(marea).equals(there.get('/books/Bo Ríos/Marea/Marea.epub')!.data)).toBe(true)
    expect(await Work.count()).toBe(3)
  })

  it('removes copies only when asked to, and never most of them at once', async () => {
    const at = path.join(copies, 'Cy', 'New', 'New.epub')
    there.delete('/books/Cy/New/New.epub')
    expect(await again()).toMatchObject({ files: 3, removed: 0 })
    expect(existsSync(at)).toBe(true)
    await request(app).patch(`/api/v2/admin/remote-folders/${id}`).set(admin).send({ removeGone: true, password: '••••••••' }).expect(200)
    expect(await again()).toMatchObject({ removed: 1 })
    expect(existsSync(path.join(copies, 'Cy'))).toBe(false)
    put('/books/Cy/New/New.epub', epub('New'))
    await again()
    const was = new Map(there)
    for (const k of [...there.keys()]) if (k.startsWith('/books/')) there.delete(k)
    const report = await again()
    expect(report.removed).toBe(0)
    expect(report.problems[0]).toMatch(/nothing was removed here/)
    for (const [k, v] of was) there.set(k, v)
  })

  it('says what went wrong, and keeps the password from other servers', async () => {
    const patch = (body: object) => request(app).patch(`/api/v2/admin/remote-folders/${id}`).set(admin).send(body)
    expect((await patch({ url: kind === 'sftp' ? 'sftp://203.0.113.5/books' : 'http://203.0.113.5/books' })).body.error).toMatch(/password again/)
    if (kind === 'sftp') {
      // Somebody else's server at the same address.
      const { port } = sshd.address() as AddressInfo
      for (const c of conns) c.end()
      await new Promise<void>((done) => sshd.close(() => done()))
      sshd = ssh(newKey())
      sshd.on('connection', (c) => conns.add(c))
      await listen(sshd, port)
      await expect(copyRemote(id)).rejects.toThrow('another key')
      expect((await shown()).lastError).toMatch(/another key/)
      expect((await patch({ password: 's3a' })).status).toBe(200)
      expect((await again()).problems).toEqual([])
    }
    expect((await patch({ enabled: false })).body.enabled).toBe(false)
    await request(app).delete(`/api/v2/admin/remote-folders/${id}`).set(admin).expect(204)
    expect(existsSync(path.join(copies, 'Bo Ríos', 'Marea', 'Marea.epub'))).toBe(true)
    expect(await Work.count()).toBe(3)
  })
})

it('never writes outside its folder', async () => {
  await freshDatabase()
  const top = path.join(tempDir('outside'), 'in')
  mkdirSync(top)
  const library = await Library.create({ name: 'B', type: 'books', folders: [top] })
  const row = await RemoteFolder.create({ libraryId: library.get('id'), kind: 'webdav', url: 'http://203.0.113.5/', folder: top })
  const file = (p: string) => ({ path: p, size: 1, stamp: 'a', mtime: null })
  const report = await copyRemote(row.get('id') as string, {
    source: { list: async () => [file('../out.epub'), file('ok.epub'), file('short.epub')], fetch: async (f, to) => writeFileSync(to, f.path === 'short.epub' ? '' : 'x'), close: () => undefined }
  })
  expect(report).toMatchObject({ files: 2, copied: 1, problems: ['short.epub: Only 0 of 1 bytes arrived'] })
  expect(existsSync(path.join(top, '..', 'out.epub'))).toBe(false)
})
