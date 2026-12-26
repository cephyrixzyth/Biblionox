import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { resetAuthConfigCache } from '../src/auth/config.js'
import { inLanguage } from '../src/i18n/index.js'
import { internetChecks, looksPublic, tooWide } from '../src/housekeeping/internet-checks.js'
import { Setting, User } from '../src/model/index.js'
import { freshDatabase, tempDir } from './helpers.js'

let db: Sequelize
const saved = process.env.BACKUP_DIR
beforeAll(async () => {
  db = await freshDatabase()
})
beforeEach(async () => {
  process.env.BACKUP_DIR = path.join(tempDir('exposed'), 'backups')
  await User.destroy({ where: {} })
  await Setting.destroy({ where: { key: 'auth' } })
  resetAuthConfigCache()
})
afterAll(async () => {
  if (saved === undefined) delete process.env.BACKUP_DIR
  else process.env.BACKUP_DIR = saved
  resetAuthConfigCache()
  await db.close()
})

async function check(env: Record<string, string> = {}) {
  const checks = (await internetChecks(db, env as NodeJS.ProcessEnv)).map((c) => ({ ...c, name: inLanguage(c.name), detail: inLanguage(c.detail) }))
  for (const c of checks) if (c.status === 'warn' || c.status === 'fail') expect(c.fix, c.name).toBeTruthy()
  return Object.fromEntries(checks.map((c) => [c.name, c]))
}

it('tells public addresses from ones at home', () => {
  for (const url of ['https://books.example.com', 'http://203.0.113.9:3334']) expect(looksPublic(url), url).toBe(true)
  for (const url of ['http://localhost:3334', 'http://tower.local', 'http://tower:3334', 'http://127.0.0.1', 'not an address', '']) expect(looksPublic(url), url).toBe(false)
})

it('knows which proxy entries cover too much', () => {
  for (const e of ['0.0.0.0/0', '10.0.0.0/8', '172.16.0.0/12', '203.0.113.0/16', '::/0', 'fc00::/7', 'uniquelocal', '10.0.0.0/255.0.0.0']) expect(tooWide(e), e).toBe(true) // leak-scan:allow (reserved ranges)
  for (const e of ['127.0.0.1', '172.18.0.0/16', '172.18.0.5/32', 'loopback', '::1', '203.0.113.9', '']) expect(tooWide(e), e).toBe(false) // leak-scan:allow (reserved ranges)
})

it('warns about a public address without https, and only notes one at home', async () => {
  expect((await check({ PUBLIC_URL: 'https://books.example.com' }))['HTTPS address'].status).toBe('ok')
  expect((await check({ PUBLIC_URL: 'http://books.example.com' }))['HTTPS address'].status).toBe('warn')
  expect((await check({ PUBLIC_URL: 'http://tower.local:3334' }))['HTTPS address'].status).toBe('info')
  expect((await check())['HTTPS address'].status).toBe('info')
})

it('warns when proxies are trusted too widely', async () => {
  expect((await check({ TRUST_PROXY: 'true' }))['Trusted proxies'].status).toBe('warn')
  expect((await check({ TRUST_PROXY: 'loopback, 0.0.0.0/0' }))['Trusted proxies'].status).toBe('warn')
  expect((await check({ TRUST_PROXY: '1' }))['Trusted proxies'].status).toBe('ok')
  expect((await check())['Reverse proxy sign-in']).toBeUndefined()
  await Setting.upsert({ key: 'auth', value: JSON.stringify({ proxy: { enabled: true, trustedProxies: ['127.0.0.1', '0.0.0.0/0'] } }) })
  resetAuthConfigCache()
  expect((await check())['Reverse proxy sign-in']).toMatchObject({ status: 'fail', detail: expect.stringContaining('0.0.0.0/0 may say') })
})

it('names admins without two-step sign-in, and leaves out those who need none', async () => {
  const on = { totpSecret: 'x', totpEnabledAt: new Date() }
  await User.create({ username: 'safe', role: 'admin', passwordHash: 'x', ...on })
  await User.create({ username: 'through-sso', role: 'admin' })
  await User.create({ username: 'left', role: 'admin', passwordHash: 'x', disabled: true })
  await User.create({ username: 'reader', role: 'user', passwordHash: 'x' })
  const name = 'Two-step sign-in for admins'
  expect((await check())[name].status).toBe('ok')
  await User.create({ username: 'bare', role: 'admin', passwordHash: 'x' })
  expect((await check({ PUBLIC_URL: 'https://books.example.com' }))[name]).toMatchObject({ status: 'warn', detail: 'Off for bare' })
  expect((await check())[name].status).toBe('info')
})

it('looks for a backup from the last days', async (ctx) => {
  if (db.getDialect() !== 'sqlite') ctx.skip()
  expect((await check())['Recent backup'].status).toBe('warn')
  mkdirSync(process.env.BACKUP_DIR!)
  const stamp = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  const { utimesSync } = await import('node:fs')
  const add = (daysAgo: number) => {
    const file = path.join(process.env.BACKUP_DIR!, `biblionox-${stamp(daysAgo)}.tar.gz`)
    writeFileSync(file, 'x')
    const at = new Date(Date.now() - daysAgo * 86_400_000)
    utimesSync(file, at, at)
  }
  add(30)
  expect((await check())['Recent backup']).toMatchObject({ status: 'warn', detail: 'The latest is 30 days old' })
  add(2)
  expect((await check())['Recent backup'].status).toBe('ok')
})
