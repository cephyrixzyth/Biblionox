import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { createApp } from '../src/app.js'
import { hashPassword } from '../src/auth/index.js'
import { resetRateLimits } from '../src/auth/rate-limit.js'
import { hiddenName } from '../src/library/library-types.js'
import { scanLibrary } from '../src/library/scan.js'
import { forgetRememberedLogins } from '../src/sync/auth.js'
import { File, Library, User, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
  admin = await userWithToken('admin')
})
afterAll(() => sequelize.close())

const touch = (p: string, body = 'book') => {
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, body)
}

describe('names that start with a dot', () => {
  it('tells hidden folders from titles', () => {
    expect(hiddenName('.git', true)).toBe(true)
    expect(hiddenName('.biblionox-trash', true)).toBe(true)
    expect(hiddenName('.hack Sign', true)).toBe(false)
    expect(hiddenName('...And Then There Were None', true)).toBe(false)
    expect(hiddenName('._cover.jpg', false)).toBe(true)
    expect(hiddenName('.hack Sign 01.epub', false)).toBe(false)
    expect(hiddenName('Plain', true)).toBe(false)
  })

  it('finds books under such folders in a scan and serves their files', async () => {
    const dir = tempDir('dots')
    touch(path.join(dir, '.hack Sign', 'Volume 1.epub'))
    touch(path.join(dir, '...And Then There Were None', 'And Then.epub'))
    touch(path.join(dir, '.stversions', 'Old Copy.epub'))
    const lib = await Library.create({ name: 'Dots', type: 'books', folders: [dir] })
    expect((await scanLibrary(sequelize, lib.get('id') as string)).added).toBe(2)
    expect(await Work.count()).toBe(2)
    for (const file of await File.findAll()) {
      const res = await request(app).get(`/api/v2/files/${file.get('id')}`).set(admin.auth)
      expect(res.status).toBe(200)
    }
  })
})

describe('e-reader sign-in', () => {
  it('stops answering after too many wrong passwords, and a new password ends a remembered one', async () => {
    resetRateLimits()
    forgetRememberedLogins()
    const user = await User.create({ username: 'kobo', passwordHash: await hashPassword('first password'), role: 'user' })
    const basic = (password: string) => 'Basic ' + Buffer.from(`kobo:${password}`).toString('base64')
    const get = (password: string) => request(app).get('/opds/v1.2/catalog').set('Authorization', basic(password))

    expect((await get('first password')).status).toBe(200)
    await user.update({ passwordHash: await hashPassword('second password') })
    expect((await get('first password')).status).toBe(401)

    for (let i = 0; i < 9; i++) expect((await get(`guess ${i}`)).status).toBe(401)
    const refused = await get('second password')
    expect(refused.status).toBe(429)
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0)
    resetRateLimits()
    expect((await get('second password')).status).toBe(200)
  })
})
