import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { resetSigningKeyCache } from '../src/auth/index.js'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { JobQueue } from '../src/jobs/queue.js'
import { initModels } from '../src/model/index.js'

const sequelize = createSequelize()
initModels(sequelize)
const queue = new JobQueue()
queue.define('noop', { stages: [{ name: 'x', run: async () => {} }] })
const app = createApp(sequelize, { queue })

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  resetSigningKeyCache()
})
afterAll(() => sequelize.close())

describe('v2 admin API', () => {
  let token = ''

  it('creates the first admin once', async () => {
    expect((await request(app).post('/api/v2/setup').send({ username: 'admin', password: 'short' })).status).toBe(400)
    const res = await request(app).post('/api/v2/setup').send({ username: 'admin', password: 'long enough pass' })
    expect(res.status).toBe(201)
    token = res.body.token
    expect((await request(app).post('/api/v2/setup').send({ username: 'again', password: 'long enough pass' })).status).toBe(409)
  })

  it('lists jobs and pauses, resumes and cancels them', async () => {
    const auth = { Authorization: `Bearer ${token}` }
    expect((await request(app).get('/api/v2/jobs')).status).toBe(401)
    const job = await queue.enqueue('noop', {}, { runAfter: new Date(Date.now() + 60_000) })
    const id = job.get('id') as string
    const list = await request(app).get('/api/v2/jobs?status=queued').set(auth)
    expect(list.body.jobs.map((j: { id: string }) => j.id)).toContain(id)
    expect((await request(app).post(`/api/v2/jobs/${id}/pause`).set(auth)).body.status).toBe('paused')
    expect((await request(app).post(`/api/v2/jobs/${id}/pause`).set(auth)).status).toBe(409)
    expect((await request(app).post(`/api/v2/jobs/${id}/resume`).set(auth)).body.status).toBe('queued')
    expect((await request(app).post(`/api/v2/jobs/${id}/cancel`).set(auth)).body.status).toBe('cancelled')
    expect((await request(app).post(`/api/v2/jobs/${id}/retry`).set(auth)).body.status).toBe('queued')
  })
})
