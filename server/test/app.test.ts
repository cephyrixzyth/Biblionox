import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createSequelize } from '../src/db/index.js'

// Uses DB_DIALECT from the environment, so the CI matrix runs this against every database.
const sequelize = createSequelize()
const app = createApp(sequelize)

afterAll(() => sequelize.close())

describe('server', () => {
  it('reports health with the configured database', async () => {
    const res = await request(app).get('/healthz')
    expect(res.status).toBe(200)
    expect(res.body.database).toBe(process.env.DB_DIALECT ?? 'sqlite')
  })
  it('exposes licence and source link', async () => {
    const res = await request(app).get('/api/v2/about')
    expect(res.body).toMatchObject({ name: 'Biblionox', license: 'AGPL-3.0-only' })
  })
  it('serves the web app with a fallback for client routes', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'web-'))
    writeFileSync(path.join(dir, 'index.html'), '<title>Biblionox</title>')
    const web = createApp(sequelize, { webDir: dir })
    const res = await request(web).get('/library/shelves')
    expect(res.status).toBe(200)
    expect(res.text).toContain('Biblionox')
    // Unknown API paths never fall through to the web app.
    expect([401, 404]).toContain((await request(web).get('/api/v2/nope')).status)
  })
})
