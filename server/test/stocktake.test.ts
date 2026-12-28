import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { Library } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let top = ''
let low = ''
const ids: Record<string, string> = {}
const post = (path: string, body: object) => request(app).post(`/api/v2/physical${path}`).set(auth).send(body)

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  auth = (await userWithToken('admin')).auth
  await Library.create({ name: 'At home', type: 'physical', folders: [] })
  const room = (await post('/rooms', { name: 'Study' })).body.id
  top = (await post(`/rooms/${room}/shelves`, { name: 'Top' })).body.id
  low = (await post(`/rooms/${room}/shelves`, { name: 'Low' })).body.id
  const add = async (key: string, body: object) => (ids[key] = (await post('/copies', body)).body.holdingId)
  await add('here', { title: 'Here', isbn: '9780306406157', shelfId: top })
  await add('twin', { title: 'Here', isbn: '9780306406157', shelfId: top })
  await add('gone', { title: 'Gone', shelfId: top })
  await add('lent', { title: 'Lent', shelfId: top })
  await add('stray', { title: 'Stray', isbn: '9780804429573', shelfId: low })
  await post(`/copies/${ids.lent}/lend`, { borrower: 'Sam' })
})
afterAll(() => sequelize.close())

const names = (list: { id: string }[]) => list.map((c) => Object.keys(ids).find((k) => ids[k] === c.id)).sort()

describe('checking a shelf', () => {
  it('tells found, missing, lent and misplaced copies apart', async () => {
    const r = await post('/stocktake', { shelfId: top, codes: ['978-0-306-40615-7', ids.here ? `https://books.example.com/copy/${ids.here}` : '', '0-8044-2957-X', '9791234567896'] })
    expect(r.status).toBe(200)
    expect(names(r.body.found)).toEqual(['here', 'twin'])
    expect(names(r.body.missing)).toEqual(['gone'])
    expect(names(r.body.lent)).toEqual(['lent'])
    expect(names(r.body.misplaced)).toEqual(['stray'])
    expect(r.body.unknown).toEqual(['9791234567896'])
  })

  it('counts one scan of a book owned twice as one copy', async () => {
    const r = await post('/stocktake', { shelfId: top, codes: ['9780306406157'] })
    expect(r.body.found).toHaveLength(1)
    expect(r.body.missing).toHaveLength(2)
  })

  it('does not call a lent book lent once it is scanned', async () => {
    const r = await post('/stocktake', { shelfId: top, codes: [`/copy/${ids.lent}`] })
    expect(names(r.body.found)).toEqual(['lent'])
    expect(r.body.lent).toEqual([])
  })

  it('needs a shelf that exists and a list of codes', async () => {
    expect((await post('/stocktake', { shelfId: '0b9e4f9c-1111-4222-8333-944455556666', codes: [] })).status).toBe(404)
    expect((await post('/stocktake', { shelfId: top, codes: 'x' })).status).toBe(400)
  })
})
