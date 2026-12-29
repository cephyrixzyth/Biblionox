import { createHmac } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const v2 = '/api/v2/auth/address'
const question = 'ab'.repeat(16)
let ada: Awaited<ReturnType<typeof userWithToken>>
let bob: Awaited<ReturnType<typeof userWithToken>>

beforeAll(async () => {
  ada = await userWithToken('ada')
  bob = await userWithToken('bob')
})
afterAll(() => sequelize.close())

const answer = async (user: string) => (await request(app).post(`${v2}/answer`).send({ user, question }).expect(200)).body.answer as string

describe('a second address', () => {
  it('gives the key only to the person signed in, each their own', async () => {
    await request(app).get(`${v2}/key`).expect(401)
    const a = (await request(app).get(`${v2}/key`).set(ada.auth).expect(200)).body
    const b = (await request(app).get(`${v2}/key`).set(bob.auth).expect(200)).body
    expect(a.user).toBe(ada.id)
    expect(a.key).toMatch(/^[0-9a-f]{64}$/)
    expect(b.key).not.toBe(a.key)
    expect(await answer(ada.id)).toBe(createHmac('sha256', a.key).update(`address|${question}`).digest('hex'))
  })

  it('answers without a sign-in, never with the key, and the same way for an account that is not there', async () => {
    const { key } = (await request(app).get(`${v2}/key`).set(ada.auth)).body
    expect(await answer(ada.id)).not.toBe(key)
    expect(await answer('nobody')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('takes only questions of the form the app sends', async () => {
    for (const body of [{}, { user: ada.id }, { user: ada.id, question: 'address-key' }, { user: 5, question }, { user: 'x'.repeat(65), question }]) await request(app).post(`${v2}/answer`).send(body).expect(400)
  })
})
