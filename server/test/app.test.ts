import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, describe, expect, it } from 'vitest'
import { contentSecurityPolicy, createApp } from '../src/app.js'
import { errorAnswer } from '../src/api/util.js'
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
    // A dot in the path to it, as under ~/.apps, must not hide the page.
    const dir = mkdtempSync(path.join(tmpdir(), '.web-'))
    writeFileSync(path.join(dir, 'index.html'), '<title>Biblionox</title>')
    const web = createApp(sequelize, { webDir: dir })
    const res = await request(web).get('/library/shelves')
    expect(res.status).toBe(200)
    expect(res.text).toContain('Biblionox')
    // The page may only run the app's own scripts; API answers carry no page policy.
    expect(res.headers['content-security-policy']).toContain("script-src 'self'")
    expect((await request(web).get('/api/v2/about')).headers['content-security-policy']).toBeUndefined()
    expect(contentSecurityPolicy({ CONTENT_SECURITY_POLICY: 'off' })).toBeNull()
    expect(contentSecurityPolicy({ CONTENT_SECURITY_POLICY: "default-src 'none'" })).toBe("default-src 'none'")
    expect(contentSecurityPolicy({ ALLOW_FRAMING: 'on' })).not.toContain('frame-ancestors')
    // Unknown API paths never fall through to the web app.
    expect([401, 404]).toContain((await request(web).get('/api/v2/nope')).status)
  })
  it('answers API mistakes as JSON, without server details', async () => {
    const broken = await request(app).post('/api/v2/login').set('Content-Type', 'application/json').send('{"username":')
    expect(broken.status).toBe(400)
    expect(broken.body).toEqual({ error: 'The request body is not valid JSON' })
    expect(broken.text).not.toMatch(/SyntaxError|node_modules/)
  })
  it('sends headers that keep files and pages from being misused', async () => {
    const res = await request(app).get('/healthz')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(res.headers['referrer-policy']).toBe('same-origin')
  })
  it('tells what the person can fix from what the server got wrong', () => {
    expect(errorAnswer(new Error('Give a name'))).toEqual({ status: 400, message: 'Give a name', internal: false })
    expect(errorAnswer(Object.assign(new Error('Wrong PIN'), { status: 401 }))).toMatchObject({ status: 401, message: 'Wrong PIN' })
    const db = Object.assign(new Error('SQLITE_ERROR: no such column: secret'), { name: 'SequelizeDatabaseError' })
    expect(errorAnswer(db)).toEqual({ status: 500, message: 'Something went wrong on the server', internal: true })
    const fs = Object.assign(new Error("ENOENT: no such file or directory, open '/data/private'"), { code: 'ENOENT', syscall: 'open' })
    expect(errorAnswer(fs).status).toBe(500)
    expect(errorAnswer(new TypeError("Cannot read properties of undefined (reading 'get')")).message).not.toContain('undefined')
  })
})
