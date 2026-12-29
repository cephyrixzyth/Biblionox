import { existsSync, rmSync } from 'node:fs'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { authorPicture, lookUpAuthor, lookUpAuthors, plainLife } from '../src/library/author-profile.js'
import { addWork } from '../src/library/catalog.js'
import { AuthorProfile, Contributor } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const cache = tempDir('authors')
process.env.CACHE_DIR = cache
const sequelize = await freshDatabase()
const app = createApp(sequelize)
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>
const id: Record<string, string> = {}

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)])
const asked: string[] = []
const answers: [RegExp, unknown][] = [
  [/search\/authors\.json\?q=Ada\+Example/, { docs: [{ key: 'OL1A', name: 'Ada Example', work_count: 90 }, { key: 'OL2A', name: 'Example, Ada', work_count: 2 }, { key: 'OL3A', name: 'Ada Exampleton', work_count: 5 }] }],
  [/search\/authors\.json/, { docs: [{ key: 'OL9A', name: 'Sam Reader', work_count: 1 }] }],
  [/authors\/OL1A\/works/, { entries: [{ title: 'Accountancy' }] }],
  [/authors\/OL2A\/works/, { entries: [{ title: 'Something' }, { title: 'The Orbit Notes' }] }],
  [/authors\/OL9A\/works/, { entries: [{ title: 'Plumbing' }] }],
  [/authors\/OL2A\.json/, { name: 'Ada Example', bio: { value: 'Ada wrote of the sea.\r\n\r\n([Source][1])\r\n\r\n  [1]: https://example.org/ada' }, birth_date: '3 May 1901', death_date: '1980', photos: [-1, 77], remote_ids: { wikidata: 'Q5' } }],
  [/wbgetclaims.*entity=Q5/, { claims: { P166: [{ mainsnak: { datavalue: { value: { id: 'Q10' } } }, qualifiers: { P585: [{ datavalue: { value: { time: '+1950-00-00T00:00:00Z' } } }] } }, { mainsnak: { datavalue: { value: { id: 'Q11' } } } }] } }],
  [/wbgetentities/, { entities: { Q10: { labels: { en: { value: 'Tide Prize' }, es: { value: 'Premio Marea' } } }, Q11: { labels: { en: { value: 'Salt Medal' } } } } }]
]
const web = (async (url: string | URL) => {
  asked.push(String(url))
  if (/covers\.openlibrary\.org\/a\/id\/77/.test(String(url))) return new Response(JPG)
  const hit = answers.find(([re]) => re.test(String(url)))
  return hit ? new Response(JSON.stringify(hit[1])) : new Response('', { status: 404 })
}) as typeof fetch

beforeAll(async () => {
  admin = await userWithToken('admin', 'admin')
  reader = await userWithToken('reader', 'user')
  for (const [title, name] of [['Orbit Notes', 'Ada Example'], ['Harbor Signal', 'Sam Reader']]) await addWork(sequelize, { title, contributors: [{ name, role: 'author' }], editions: [] } as never)
  for (const c of await Contributor.findAll()) id[c.get('name') as string] = c.get('id') as string
})
afterAll(async () => {
  await sequelize.close()
  rmSync(cache, { recursive: true, force: true })
})

describe('an author looked up', () => {
  it('is the one of that name who wrote a book here', async () => {
    const found = await lookUpAuthor(id['Ada Example'], web)
    expect(found).toMatchObject({ life: 'Ada wrote of the sea.', born: '3 May 1901', died: '1980', source: 'https://openlibrary.org/authors/OL2A' })
    expect(found!.awards).toEqual([{ en: 'Tide Prize', es: 'Premio Marea', year: 1950 }, { en: 'Salt Medal', es: null, year: null }])
    // The name is all that leaves here.
    expect(asked.some((u) => /Orbit|Harbor/.test(u))).toBe(false)
  })

  it('stays unknown when only the name fits', async () => {
    expect(await lookUpAuthor(id['Sam Reader'], web)).toBeNull()
  })

  it('shows on their page, with a picture kept here', async () => {
    const page = await request(app).get(`/api/v2/authors/${id['Ada Example']}`).set(reader.auth)
    expect(page.body.profile).toMatchObject({ life: 'Ada wrote of the sea.', picture: true })
    expect((await request(app).get(`/api/v2/authors/${id['Sam Reader']}`).set(reader.auth)).body.profile).toBeNull()
    const first = await authorPicture(id['Ada Example'], web)
    expect(existsSync(first!.path)).toBe(true)
    const before = asked.length
    const pic = await request(app).get(`/api/v2/authors/${id['Ada Example']}/picture`).set(reader.auth)
    expect(pic.headers['content-type']).toBe('image/jpeg')
    expect(asked.length).toBe(before)
    expect((await request(app).get(`/api/v2/authors/${id['Sam Reader']}/picture`).set(reader.auth)).status).toBe(404)
  })

  it('is taken off by an admin only, and then left alone', async () => {
    const url = `/api/v2/authors/${id['Ada Example']}/profile`
    expect((await request(app).delete(url).set(reader.auth)).status).toBe(403)
    expect((await request(app).post(url).set(reader.auth)).status).toBe(403)
    await request(app).delete(url).set(admin.auth).expect(204)
    expect((await request(app).get(`/api/v2/authors/${id['Ada Example']}`).set(reader.auth)).body.profile).toBeNull()
    const before = asked.length
    expect(await lookUpAuthors({ fetch: web, pause: 0 })).toEqual({ looked: 0, found: 0 })
    expect(asked.length).toBe(before)
  })

  it('looks up everyone not looked up yet', async () => {
    await AuthorProfile.destroy({ where: {} })
    expect(await lookUpAuthors({ fetch: web, pause: 0 })).toEqual({ looked: 2, found: 1 })
  })
})

it('makes a life story plain text', () => {
  expect(plainLife('Born in **York**.\n\nSee [her site](https://example.org).\n----------\nAlso: x')).toBe('Born in York.\n\nSee her site.')
  expect(plainLife({ value: '' })).toBeNull()
  expect(plainLife(undefined)).toBeNull()
})
