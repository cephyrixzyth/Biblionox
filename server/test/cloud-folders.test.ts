import { createVerify, generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { decrypt } from '../src/acquisition/secrets.js'
import { JobQueue } from '../src/jobs/queue.js'
import { defineLibraryJobs } from '../src/library/scan.js'
import { Library, RemoteFolder } from '../src/model/index.js'
import { cloudAddress, setCloudFetch } from '../src/remote/cloud.js'
import { copyRemote, defineRemoteJobs } from '../src/remote/service.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'
import { makeEpub } from './helpers/epub.js'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keyFile = JSON.stringify({ type: 'service_account', client_email: 'books@example.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: 'https://evil.invalid/' })
const salt = Buffer.from(makeEpub('Salt'))
const tide = Buffer.from(makeEpub('Tide'))
const DAY = '2026-12-01T10:00:00.000Z'

const asked: { host: string; path: string; auth: string | null }[] = []
let microsoftTurn = 0
let busy = 1
let signedIn = false

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })
/** The three clouds, as far as they are used. */
const clouds = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(String(input))
  const auth = new Headers(init?.headers).get('authorization')
  asked.push({ host: url.host, path: url.pathname, auth })
  const body = String(init?.body ?? '')
  const form = new URLSearchParams(body)
  switch (url.host) {
    case 'oauth2.googleapis.com': {
      const [head, claim, sign] = form.get('assertion')!.split('.')
      expect(createVerify('RSA-SHA256').update(`${head}.${claim}`).verify(publicKey, sign, 'base64url')).toBe(true)
      expect(JSON.parse(Buffer.from(claim, 'base64url').toString())).toMatchObject({ iss: 'books@example.com', scope: 'https://www.googleapis.com/auth/drive.readonly' })
      return json({ access_token: 'g-pass', expires_in: 3600 })
    }
    case 'www.googleapis.com': {
      if (auth !== 'Bearer g-pass') return json({ error: { message: 'no' } }, 401)
      const id = url.pathname.split('/')[4]
      if (url.searchParams.get('alt') === 'media') return new Response(id === 'salt-file' ? salt : tide)
      if (id) return id === 'folder-of-books' ? json({ mimeType: 'application/vnd.google-apps.folder' }) : json({ error: { message: 'File not found' } }, 404)
      const parent = /'(.+)' in parents/.exec(url.searchParams.get('q')!)![1]
      if (parent === 'sub') return json({ files: [{ id: 'tide-b', name: 'Tide.epub', mimeType: 'application/epub+zip', size: String(tide.length), md5Checksum: 'b', modifiedTime: DAY }, { id: 'tide-a', name: 'Tide.epub', mimeType: 'application/epub+zip', size: '5', md5Checksum: 'a', modifiedTime: DAY }] })
      if (url.searchParams.get('pageToken') !== 'two') return json({ nextPageToken: 'two', files: [{ id: 'sub', name: 'Bo/Tide', mimeType: 'application/vnd.google-apps.folder' }, { id: 'doc', name: 'Notes.epub', mimeType: 'application/vnd.google-apps.document' }] })
      return json({ files: [{ id: 'salt-file', name: 'Salt.epub', mimeType: 'application/epub+zip', size: String(salt.length), md5Checksum: 's', modifiedTime: DAY }] })
    }
    case 'api.dropboxapi.com': {
      if (url.pathname === '/oauth2/token') {
        if (form.get('client_secret') !== 'hush') return json({ error: 'invalid_client' }, 400)
        if (form.get('grant_type') === 'authorization_code') return form.get('code') === 'from-dropbox' ? json({ access_token: 'x', refresh_token: 'd-keep' }) : json({ error: 'invalid_grant', error_description: "code doesn't exist" }, 400)
        return form.get('refresh_token') === 'd-keep' ? json({ access_token: 'd-pass', expires_in: 14400 }) : json({ error: 'invalid_grant' }, 400)
      }
      if (busy-- > 0) return json({ error_summary: 'too_many_requests/' }, 429, { 'retry-after': '1' })
      const file = (p: string, id: string, data: Buffer) => ({ '.tag': 'file', id, path_display: p, size: data.length, content_hash: `h-${id}`, server_modified: DAY })
      if (url.pathname.endsWith('/continue')) return json({ entries: [file('/Books/Bo/Tide.epub', 'id:tide', tide), file('/Books/.hidden/x.epub', 'id:no', tide)], has_more: false })
      if ((JSON.parse(body) as { path: string }).path !== '/Books') return json({ error_summary: 'path/not_found/..' }, 409)
      return json({ entries: [{ '.tag': 'folder', path_display: '/Books/Bo' }, file('/Books/Salt.epub', 'id:salt', salt)], has_more: true, cursor: 'c' })
    }
    case 'content.dropboxapi.com':
      return new Response((JSON.parse(new Headers(init?.headers).get('dropbox-api-arg')!) as { path: string }).path === 'id:salt' ? salt : tide)
    case 'login.microsoftonline.com': {
      if (url.pathname.endsWith('/devicecode')) return json({ device_code: 'long', user_code: 'ABCD-1234', verification_uri: 'https://microsoft.com/devicelogin' })
      if (form.get('device_code')) return signedIn ? json({ access_token: 'x', refresh_token: 'm-0' }) : json({ error: 'authorization_pending' }, 400)
      return form.get('refresh_token') === `m-${microsoftTurn}` ? json({ access_token: 'm-pass', expires_in: 3600, refresh_token: `m-${++microsoftTurn}` }) : json({ error: 'invalid_grant' }, 400)
    }
    case 'graph.microsoft.com': {
      if (auth !== 'Bearer m-pass') return json({ error: { message: 'no' } }, 401)
      const file = (id: string, name: string, data: Buffer) => ({ id, name, size: data.length, file: {}, cTag: `c-${id}`, lastModifiedDateTime: DAY })
      if (url.pathname.endsWith('/content')) return new Response(null, { status: 302, headers: { location: `https://files.invalid/${url.pathname.includes('salt') ? 'salt' : 'tide'}` } })
      if (url.pathname === '/v1.0/me/drive/root:/My%20Books') return json({ id: 'top', folder: {} })
      if (url.pathname.endsWith('/items/top/children')) return json(url.searchParams.has('skip') ? { value: [file('salt', 'Salt.epub', salt)] } : { value: [{ id: 'bo', name: 'Bo', folder: {} }, { id: 'note', name: 'Notebook', package: {} }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/drive/items/top/children?skip=1' })
      if (url.pathname.endsWith('/items/bo/children')) return json({ value: [file('tide', 'Tide.epub', tide)] })
      return json({ error: { message: 'Item not found' } }, 404)
    }
    case 'files.invalid':
      return new Response(url.pathname === '/salt' ? salt : tide)
  }
  throw new Error(`Nothing expected at ${url.href}`)
}

const app = createApp()
const queue = new JobQueue()
let admin: Record<string, string>
let libraryId: string

beforeAll(async () => {
  await freshDatabase()
  admin = (await userWithToken('root', 'admin')).auth
  libraryId = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  defineLibraryJobs(queue)
  defineRemoteJobs(queue)
  setCloudFetch(clouds as typeof fetch)
})
afterAll(() => setCloudFetch(undefined))

const add = (body: object) => request(app).post('/api/v2/admin/remote-folders').set(admin).send({ libraryId, ...body })
const signIn = (body: object) => request(app).post('/api/v2/admin/remote-folders/sign-in').set(admin).send(body)
/** Copies it all, and then finds nothing new. */
async function copies(id: string, folder: string, inBo: string) {
  expect(await copyRemote(id)).toMatchObject({ files: 2, copied: 2, problems: [] })
  expect(readFileSync(path.join(folder, 'Salt.epub')).equals(salt)).toBe(true)
  expect(await copyRemote(id)).toMatchObject({ files: 2, copied: 0 })
  return readFileSync(path.join(folder, inBo, 'Tide.epub'))
}

describe('a folder in the cloud', () => {
  it('has an address people can type in more than one way', () => {
    const link = 'https://drive.google.com/drive/folders/folder-of-books'
    for (const typed of [`${link}?usp=sharing`, 'https://drive.google.com/open?id=folder-of-books', 'folder-of-books']) expect(cloudAddress('gdrive', typed)).toBe(link)
    expect(() => cloudAddress('gdrive', 'my books')).toThrow(/Give the link/)
    expect(['/My Books/', 'My Books', 'onedrive:/My Books', ''].map((p) => cloudAddress('onedrive', p))).toEqual(['onedrive:/My Books', 'onedrive:/My Books', 'onedrive:/My Books', 'onedrive:/'])
    expect(() => cloudAddress('dropbox', '/a/../b')).toThrow(/by its place/)
  })

  it('is read from Google Drive with a service account', async () => {
    const folder = path.join(tempDir('gdrive'), 'copies')
    expect((await add({ kind: 'gdrive', url: 'folder-of-books', privateKey: '{}' })).body.error).toMatch(/key file/)
    expect((await add({ kind: 'gdrive', url: 'not-shared-folder', privateKey: keyFile })).body.error).toMatch(/not shared/)
    const made = await add({ kind: 'gdrive', url: 'folder-of-books', privateKey: keyFile, folder })
    expect(made.body).toMatchObject({ kind: 'gdrive', username: 'books@example.com', privateKey: '••••••••' })
    expect(JSON.stringify(made.body)).not.toContain('PRIVATE')
    // Two files with one name: the same one each time, and that one says it is 5 bytes long.
    const report = await copyRemote(made.body.id)
    expect(report).toMatchObject({ files: 2, copied: 1 })
    expect(report!.problems).toEqual([expect.stringMatching(/^Bo-Tide\/Tide\.epub: Only \d+ of 5 bytes/)])
    expect(readFileSync(path.join(folder, 'Salt.epub')).equals(salt)).toBe(true)
  })

  it('is read from Dropbox after a sign-in with a code', async () => {
    const mine = { kind: 'dropbox', username: 'key', password: 'hush' }
    const { url } = (await signIn(mine)).body as { url: string }
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ client_id: 'key', response_type: 'code', token_access_type: 'offline' })
    expect((await signIn({ ...mine, code: 'wrong' })).body.error).toMatch(/refused the sign-in: code doesn't exist/)
    expect((await add({ ...mine, url: '/Books' })).body.error).toBe('Sign in to it again')
    const { ticket } = (await signIn({ ...mine, code: ' from-dropbox ' })).body as { ticket: string }
    expect(ticket).not.toContain('d-keep')
    // A sign-in for one app is no use with another.
    expect((await add({ ...mine, username: 'other', url: '/Books', ticket })).body.error).toBe('Sign in to it again')
    expect((await add({ ...mine, url: '/Nope', ticket })).body.error).toMatch(/no such folder/)
    const folder = path.join(tempDir('dropbox'), 'copies')
    const made = await add({ ...mine, url: 'Books', ticket, folder })
    expect(made.body).toMatchObject({ url: 'dropbox:/Books', password: '••••••••', privateKey: '••••••••' })
    expect((await copies(made.body.id, folder, 'Bo')).equals(tide)).toBe(true)
    await request(app).patch(`/api/v2/admin/remote-folders/${made.body.id}`).set(admin).send({ removeGone: true, password: '••••••••' }).expect(200)
    const other = await request(app).patch(`/api/v2/admin/remote-folders/${made.body.id}`).set(admin).send({ username: 'other' })
    expect(other.body.error).toBe('Sign in to it again')
  })

  it('is read from OneDrive after typing a code at Microsoft, and keeps each new sign-in', async () => {
    const mine = { kind: 'onedrive', username: 'client' }
    const begun = (await signIn(mine)).body as { url: string; userCode: string; code: string }
    expect(begun).toEqual({ url: 'https://microsoft.com/devicelogin', userCode: 'ABCD-1234', code: 'long' })
    expect((await signIn({ ...mine, code: begun.code })).body.error).toMatch(/Finish signing in/)
    signedIn = true
    const { ticket } = (await signIn({ ...mine, code: begun.code })).body as { ticket: string }
    const folder = path.join(tempDir('onedrive'), 'copies')
    const made = await add({ ...mine, url: '/My Books', ticket, folder })
    expect(made.status).toBe(201)
    asked.length = 0
    expect((await copies(made.body.id, folder, 'Bo')).equals(tide)).toBe(true)
    expect(microsoftTurn).toBe(3)
    expect(await decrypt((await RemoteFolder.findByPk(made.body.id))!.get('privateKey') as string)).toBe('m-3')
    // The files come from another address, which is not shown the sign-in.
    const files = asked.filter((a) => a.host === 'files.invalid')
    expect(files).toHaveLength(2)
    expect(files.every((a) => a.auth === null)).toBe(true)
  })

  it('is for admins, and only for clouds it knows', async () => {
    const ana = (await userWithToken('ana', 'user')).auth
    await request(app).post('/api/v2/admin/remote-folders/sign-in').set(ana).send({ kind: 'dropbox', username: 'key' }).expect(403)
    expect((await signIn({ kind: 'sftp' })).status).toBe(400)
  })
})
