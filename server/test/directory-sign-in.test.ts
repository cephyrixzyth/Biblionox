import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { decrypt } from '../src/acquisition/secrets.js'
import { createApp } from '../src/app.js'
import { getAuthConfig } from '../src/auth/config.js'
import { hashPassword } from '../src/auth/index.js'
import { filterText, shortName } from '../src/auth/ldap.js'
import { resetRateLimits } from '../src/auth/rate-limit.js'
import { AuthSession, User, UserIdentity } from '../src/model/index.js'
import { fakeDirectory, type FakeEntry } from './fake-directory.js'
import { freshDatabase } from './helpers.js'

const BASE = 'dc=example,dc=com'
const person = (uid: string, password: string, groups: string[], extra: Record<string, string[]> = {}): FakeEntry => ({
  dn: `uid=${uid},ou=people,${BASE}`,
  password,
  attributes: { objectClass: ['person'], uid: [uid], mail: [`${uid}@example.com`], entryUUID: [`id-of-${uid}`], memberOf: groups.map((g) => `cn=${g},ou=groups,${BASE}`), ...extra }
})
const people = [
  { dn: BASE, attributes: { objectClass: ['domain'] } },
  { dn: `cn=reader,${BASE}`, password: 'reader pass', attributes: { objectClass: ['device'] } },
  person('marta', 'marta pass', ['Readers']),
  person('ada', 'ada in the directory', ['Readers']),
  person('boss', 'boss pass', ['Library Admins']),
  person('stray', 'stray pass', []),
  { dn: `cn=night,ou=clubs,${BASE}`, attributes: { objectClass: ['groupOfNames'], cn: ['night'], member: [`uid=stray,ou=people,${BASE}`] } }
]

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const directory = await fakeDirectory(people)
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` })
const login = (username: string, password: string) => request(app).post('/api/v2/login').send({ username, password })
let admin = ''
const save = (ldap: Record<string, unknown>, rest = {}) => request(app).put('/api/v2/admin/auth').set(bearer(admin)).send({ ldap, ...rest })

beforeAll(async () => {
  await User.create({ username: 'ada', passwordHash: await hashPassword('correct horse'), role: 'user' })
  await User.create({ username: 'root', passwordHash: await hashPassword('admin password'), role: 'admin' })
  admin = (await login('root', 'admin password')).body.token
})
beforeEach(() => resetRateLimits())
afterAll(async () => {
  await directory.close()
  await sequelize.close()
})

describe('directory names and filters', () => {
  it('makes what someone types safe in a filter', () => {
    expect(filterText('a*)(uid=\\b')).toBe('a\\2a\\29\\28uid=\\5cb')
    expect(filterText('Zoë')).toBe('Zo\\c3\\ab')
  })
  it('takes the short name out of a full one', () => {
    expect(shortName('CN=Night\\, late readers,OU=x,DC=y')).toBe('Night, late readers')
    expect(shortName('no name')).toBe('no name')
  })
})

describe('signing in with a directory password', () => {
  it('does nothing until it is on, and checks the settings', async () => {
    expect((await login('marta', 'marta pass')).status).toBe(401)
    expect((await save({ enabled: true, url: 'http://x' })).body.error).toMatch(/address of your directory/)
    expect((await save({ enabled: true, url: directory.url })).body.error).toMatch(/where in the directory/)
    expect((await save({ enabled: true, url: directory.url, baseDn: BASE, userFilter: '(uid=marta)' })).body.error).toMatch(/must contain/)
    const ok = await save({ enabled: true, url: directory.url, baseDn: BASE, bindDn: `cn=reader,${BASE}`, bindPassword: 'reader pass', roleGroups: { admin: 'library admins', user: `cn=Readers,ou=groups,${BASE}` } })
    expect(ok.status).toBe(200)
    expect(ok.body.ldap.bindPassword).not.toContain('reader')
    const stored = (await getAuthConfig()).ldap.bindPassword
    expect(stored).not.toContain('reader pass')
    expect(await decrypt(stored)).toBe('reader pass')
    // Saving the page again keeps it, but it never goes to another address.
    expect((await save(ok.body.ldap)).status).toBe(200)
    expect((await getAuthConfig()).ldap.bindPassword).toBe(stored)
    expect((await save({ ...ok.body.ldap, url: 'ldap://203.0.113.5' })).body.error).toMatch(/password again/)
  })

  it('makes an account the first time and finds it the next', async () => {
    const first = await login('marta', 'marta pass')
    expect(first.body.user).toMatchObject({ username: 'marta', role: 'user' })
    expect((await login('MARTA', 'marta pass')).body.user.id).toBe(first.body.user.id)
    expect(await User.count({ where: { username: 'marta' } })).toBe(1)
    expect((await UserIdentity.findOne({ where: { userId: first.body.user.id } }))!.get()).toMatchObject({ provider: 'ldap', subject: 'id-of-marta', email: 'marta@example.com' })
    expect((await AuthSession.findOne({ where: { userId: first.body.user.id } }))!.get('method')).toBe('directory')
    // No copy of the password is kept.
    expect((await User.findByPk(first.body.user.id))!.get('passwordHash')).toBeNull()
  })

  it('refuses wrong, empty and made-up names and passwords, and counts them', async () => {
    const before = directory.binds.length
    for (const [u, p] of [['marta', 'nope'], ['marta', ''], ['*', 'marta pass'], ['nobody', 'x'], ['marta)(uid=*', 'marta pass']]) expect([u, (await login(u, p)).status]).toEqual([u, 401])
    // Only the reading account got in.
    expect(new Set(directory.binds.slice(before))).toEqual(new Set([`cn=reader,${BASE}`]))
    for (let i = 0; i < 10; i++) await login('marta', 'guess')
    expect((await login('marta', 'marta pass')).status).toBe(429)
  })

  it('gives the role of the first group that matches, and updates it', async () => {
    expect((await login('boss', 'boss pass')).body.user.role).toBe('admin')
    const boss = people.find((p) => p.dn.startsWith('uid=boss'))!
    boss.attributes.memberOf = [`cn=Readers,ou=groups,${BASE}`]
    expect((await login('boss', 'boss pass')).body.user.role).toBe('user')
  })

  it('looks for groups that list their members, and can turn away everyone else', async () => {
    await save({ requireGroup: true }).expect(200)
    const no = await login('stray', 'stray pass')
    expect([no.status, no.body.error]).toEqual([403, "Your directory account isn't in a group that may use this server"])
    await save({ groupBaseDn: `ou=clubs,${BASE}`, roleGroups: { guest: 'night', user: 'Readers' } }).expect(200)
    expect((await login('stray', 'stray pass')).body.user.role).toBe('guest')
  })

  it('never takes over an account with the same name; its owner links it', async () => {
    const taken = await login('ada', 'ada in the directory')
    expect(taken.status).toBe(403)
    expect(taken.body.error).toMatch(/already an account called ada/)
    const ada = (await login('ada', 'correct horse')).body
    const link = (password: string, token = ada.token, username = 'ada') => request(app).post('/api/v2/account/directory').set(bearer(token)).send({ username, password })
    expect((await link('wrong')).status).toBe(400)
    expect((await link('ada in the directory')).status).toBe(201)
    expect((await login('ada', 'ada in the directory')).body.user.id).toBe(ada.user.id)
    expect((await login('ada', 'correct horse')).body.user.id).toBe(ada.user.id)
    expect((await link('ada in the directory', admin)).status).toBe(409)
  })

  it('works for apps that send a name and password, and for people while passwords here are off', async () => {
    expect((await request(app).get('/opds').auth('marta', 'marta pass')).status).toBe(302)
    expect((await request(app).get('/opds').auth('marta', 'wrong')).status).toBe(401)
    await save({}, { passwordLogin: false }).expect(200)
    expect((await request(app).get('/api/v2/auth/methods')).body).toMatchObject({ password: true, directory: true })
    expect((await login('marta', 'marta pass')).status).toBe(200)
    expect((await login('ada', 'correct horse')).status).toBe(403)
    expect((await login('ada', 'ada in the directory')).status).toBe(200)
    await save({}, { passwordLogin: true }).expect(200)
  })

  it('keeps turned-off accounts out', async () => {
    await User.update({ disabled: true }, { where: { username: 'marta' } })
    expect((await login('marta', 'marta pass')).status).toBe(401)
    await User.update({ disabled: false }, { where: { username: 'marta' } })
  })

  it('tells an admin what the directory says about someone', async () => {
    const test = (body = {}, token = admin) => request(app).post('/api/v2/admin/auth/directory/test').set(bearer(token)).send(body)
    expect((await test()).body).toEqual({ ok: true, person: null })
    expect((await test({ username: 'marta' })).body.person).toMatchObject({ dn: `uid=marta,ou=people,${BASE}`, email: 'marta@example.com', role: 'user', groups: expect.arrayContaining(['Readers']) })
    expect((await test({}, (await login('ada', 'correct horse')).body.token)).status).toBe(403)
    await save({ bindPassword: 'wrong' }).expect(200)
    expect((await test()).status).toBe(400)
  })

  it('says so when the directory is down, and still lets accounts of its own in', async () => {
    await save({ url: 'ldap://127.0.0.1:1', bindPassword: 'x' }).expect(200)
    const res = await login('marta', 'marta pass')
    expect([res.status, res.body.error]).toEqual([503, "The directory that checks passwords didn't answer. Try again in a while."])
    expect((await login('root', 'admin password')).status).toBe(200)
  })
})
