import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { Job, Library } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let dir: string

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
  dir = mkdtempSync(path.join(os.tmpdir(), 'doctor-'))
})
afterAll(async () => {
  await sequelize.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('doctor', () => {
  it('checks the database, folders, tools and jobs for admins only', async () => {
    const admin = await userWithToken('doc-admin')
    const reader = await userWithToken('doc-reader', 'user')
    const lib = await Library.create({ name: 'Doctor books', type: 'books', folders: [dir, path.join(dir, 'gone')] })
    await Job.create({ type: 'library.scan', status: 'failed', error: 'Folder vanished\nstack', finishedAt: new Date() })

    await request(app).get('/api/v2/admin/doctor').set(reader.auth).expect(403)
    const res = await request(app).get('/api/v2/admin/doctor').set(admin.auth).expect(200)
    const checks = res.body.checks as { group: string; name: string; status: string; detail: string; fix?: string }[]
    const find = (group: string, name: string, detail?: string) => checks.filter((c) => c.group === group && c.name === name && (!detail || c.detail.includes(detail)))

    expect(find('database', 'Connection')[0].status).toBe('ok')
    expect(find('database', 'Schema')[0]).toMatchObject({ status: 'ok' })
    expect(find('folders', 'Doctor books', dir)[0].status).toBe('ok')
    expect(find('folders', 'Doctor books', 'gone')[0]).toMatchObject({ status: 'fail' })
    expect(find('jobs', 'Failed jobs')[0]).toMatchObject({ status: 'warn' })
    expect(find('jobs', 'Failed jobs')[0].detail).toContain('Folder vanished')
    expect(find('jobs', 'Failed jobs')[0].detail).not.toContain('stack')
    expect(find('connections', 'Download clients and indexers')[0].status).toBe('info')
    expect(find('tools', 'ffmpeg')).toHaveLength(1)
    expect(find('tools', 'Comic archives')[0].status).toBe('ok')
    for (const c of checks) expect(['ok', 'warn', 'fail', 'info']).toContain(c.status)
    await lib.destroy()
  })
})
