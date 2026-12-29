import request from 'supertest'
import { afterAll, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { quoteFromText } from '../src/physical/quote.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
afterAll(() => sequelize.close())

it('turns the lines of a page into running text', () => {
  expect(quoteFromText('The boats came in before the light-\nhouse was lit, and no-\nbody spoke.\n\nIn the\nmorning — 7 of them\n\n  - 142 -\n\f')).toBe('The boats came in before the lighthouse was lit, and nobody spoke.\n\nIn the morning — 7 of them')
  expect(quoteFromText('Anglo-\nSaxon, and 12\n12\n')).toBe('Anglo-Saxon, and 12')
  expect(quoteFromText(' \n\n 7 \n')).toBe('')
})

it('wants someone signed in, and a photo', async () => {
  const ben = await userWithToken('ben', 'user')
  expect((await request(app).get('/api/v2/annotations/photo')).status).toBe(401)
  expect((await request(app).post('/api/v2/annotations/photo')).status).toBe(401)
  expect(typeof (await request(app).get('/api/v2/annotations/photo').set(ben.auth)).body.photo).toBe('boolean')
  expect((await request(app).post('/api/v2/annotations/photo').set(ben.auth)).status).toBe(400)
})
