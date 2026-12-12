import request from 'supertest'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { User } from '../src/model/index.js'
import { freshDatabase } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(() => sequelize.close())

describe('first-run setup', () => {
  it('makes one admin, even when asked twice at once', async () => {
    const [a, b] = await Promise.all([
      request(app).post('/api/v2/setup').send({ username: 'first', password: 'long enough' }),
      request(app).post('/api/v2/setup').send({ username: 'second', password: 'long enough' })
    ])
    expect([a.status, b.status].sort()).toEqual([201, 409])
    expect(await User.count({ where: { role: 'admin' } })).toBe(1)
  })
})
