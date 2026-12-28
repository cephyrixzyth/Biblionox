import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let ada: Record<string, string>
let ben: Record<string, string>
let workId = ''
const url = () => `/api/v2/journal/works/${workId}/impressions`

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  workId = ((await addWork(sequelize, { title: 'Orbit Notes', editions: [{ format: 'ebook', holdings: [{ kind: 'local', files: [] }] }] })) as Work).get('id') as string
  ada = (await userWithToken('ada', 'user')).auth
  ben = (await userWithToken('ben', 'user')).auth
})
afterAll(() => sequelize.close())

describe('what a book was like', () => {
  it('starts empty', async () => {
    const r = await request(app).get(url()).set(ada)
    expect(r.status).toBe(200)
    expect(r.body.mine).toEqual({ aspects: {}, moods: [], pace: null, contentNotes: [] })
    expect(r.body.others.people).toBe(0)
  })

  it('keeps stars for each part, moods, pace and content notes, and drops repeats', async () => {
    const put = await request(app).put(url()).set(ada).send({ aspects: { plot: 4.5, writing: 3 }, moods: ['tense', 'funny', 'tense'], pace: 'fast', contentNotes: [' War ', 'war', 'Grief'] })
    expect(put.status).toBe(200)
    const mine = (await request(app).get(url()).set(ada)).body.mine
    expect(mine).toEqual({ aspects: { plot: 4.5, writing: 3 }, moods: ['tense', 'funny'], pace: 'fast', contentNotes: ['War', 'Grief'] })
  })

  it('changes only what is sent, and clears a part with null', async () => {
    await request(app).put(url()).set(ada).send({ aspects: { writing: null, ending: 2 } })
    const mine = (await request(app).get(url()).set(ada)).body.mine
    expect(mine.aspects).toEqual({ plot: 4.5, ending: 2 })
    expect(mine.pace).toBe('fast')
  })

  it.each([[{ aspects: { plot: 6 } }], [{ aspects: { smell: 3 } }], [{ moods: ['sparkly'] }], [{ pace: 'warp' }], [{ contentNotes: 'war' }]])('refuses %j', async (body) => {
    expect((await request(app).put(url()).set(ada).send(body)).status).toBe(400)
  })

  it('adds up what others thought, leaving out books they keep private', async () => {
    await request(app).put(url()).set(ben).send({ aspects: { plot: 2 }, moods: ['tense'], pace: 'slow', contentNotes: ['grief'] })
    const seen = (await request(app).get(url()).set(ada)).body.others
    expect(seen).toEqual({ people: 1, aspects: { plot: 2 }, moods: [{ id: 'tense', count: 1 }], pace: [{ id: 'slow', count: 1 }], contentNotes: [{ text: 'grief', count: 1 }] })
    await request(app).patch(`/api/v2/journal/works/${workId}`).set(ben).send({ private: true })
    expect((await request(app).get(url()).set(ada)).body.others.people).toBe(0)
  })

  it('is not found for a book that is not there', async () => {
    expect((await request(app).get('/api/v2/journal/works/0b9e4f9c-1111-4222-8333-944455556666/impressions').set(ada)).status).toBe(404)
  })
})
