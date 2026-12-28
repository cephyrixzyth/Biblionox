import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { softDeleteAnnotation, upsertAnnotation } from '../src/library/annotations.js'
import { addWork } from '../src/library/catalog.js'
import { cleanTopics } from '../src/library/topics.js'
import { AnnotationTopic, Library, User, Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let otherAuth: Record<string, string>
let userId = ''
let workId = ''
const marks: string[] = []

const api = (path: string, who = auth) => request(app).get(`/api/v2/annotations${path}`).set(who)
const tag = (id: string, topics: unknown, who = auth) => request(app).put(`/api/v2/annotations/${id}/topics`).set(who).send({ topics })

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const libraryId = (await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })).get('id') as string
  const w = (await addWork(sequelize, { title: 'Harbor Signal', contributors: [{ name: 'Sam Reader', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [{ path: '/books/h.epub' }] }] }] })) as Work
  workId = w.get('id') as string
  const u = await userWithToken('reader', 'user')
  userId = u.id
  auth = u.auth
  otherAuth = (await userWithToken('neighbour', 'user')).auth
  for (const text of ['Tides keep time.', 'A lantern on the quay.']) {
    marks.push((await upsertAnnotation({ userId, source: 'app', kind: 'highlight', workId, text, note: 'mine' })).annotation.get('id') as string)
  }
})
afterAll(() => sequelize.close())

describe('topics on highlights', () => {
  it('tidies what is typed', () => {
    expect(cleanTopics(['  #the   sea ', 'The Sea', 'Café', 'cafe', '', 'a,b'])).toEqual(['the sea', 'Café', 'a b'])
    expect(() => cleanTopics('sea')).toThrow(/list/)
    expect(() => cleanTopics(Array.from({ length: 21 }, (_, i) => `t${i}`))).toThrow(/Up to 20/)
  })

  it('saves them, joins spellings and counts them across highlights', async () => {
    expect((await tag(marks[0], ['Sea', 'Time']).expect(200)).body.topics).toEqual(['Sea', 'Time'])
    expect((await tag(marks[1], ['sea']).expect(200)).body.topics).toEqual(['Sea'])
    expect((await api('/topics').expect(200)).body.topics).toEqual([{ name: 'Sea', count: 2 }, { name: 'Time', count: 1 }])
    const list = (await api('?topic=time').expect(200)).body.annotations
    expect(list).toMatchObject([{ id: marks[0], topics: ['Sea', 'Time'], workTitle: 'Harbor Signal' }])
    expect((await api('?topic=').expect(200)).body.annotations).toHaveLength(2)
    expect((await api('?topic=none').expect(200)).body.annotations).toEqual([])
  })

  it('keeps them to their owner', async () => {
    await tag(marks[0], ['theirs'], otherAuth).expect(404)
    expect((await api('/topics', otherAuth).expect(200)).body.topics).toEqual([])
    expect((await api('?topic=sea', otherAuth).expect(200)).body.annotations).toEqual([])
    await tag(marks[0], [3]).expect(400)
  })

  it('goes out with every export', async () => {
    const json = (await api('/export/json').expect(200)).body.annotations as { id: string; topics: string[] }[]
    expect(json.find((a) => a.id === marks[0])!.topics).toEqual(['Sea', 'Time'])
    expect((await api('/export/markdown').expect(200)).text).toContain('**Topics:** Sea, Time')
    expect((await api('/export/readwise').expect(200)).text).toContain('.Sea .Time')
  })

  it('does not name a book a person may no longer see', async () => {
    await User.update({ allLibraries: false }, { where: { id: userId } })
    try {
      expect((await api('?topic=time').expect(200)).body.annotations[0].workTitle).toBeNull()
    } finally {
      await User.update({ allLibraries: true }, { where: { id: userId } })
    }
  })

  it('leaves out deleted highlights, and forgets them with the highlight', async () => {
    await softDeleteAnnotation(marks[0], userId)
    expect((await api('/topics').expect(200)).body.topics).toEqual([{ name: 'Sea', count: 1 }])
    const { Annotation } = await import('../src/model/index.js')
    await Annotation.destroy({ where: { id: marks[0] } })
    expect(await AnnotationTopic.count({ where: { annotationId: marks[0] } })).toBe(0)
  })
})
