import request from 'supertest'
import { afterAll, beforeEach, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { applyMatch, editBook, effectiveBook } from '../src/library/book-metadata.js'
import { addWork } from '../src/library/catalog.js'
import { setOverride } from '../src/library/metadata.js'
import { workTags } from '../src/library/tags.js'
import { loadWork } from '../src/library/work-query.js'
import { Edition } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const admin = await userWithToken('undo-admin')
const reader = await userWithToken('undo-reader', 'user')
afterAll(() => sequelize.close())

let id: string
const call = (method: 'get' | 'post' | 'patch', path: string, who = admin) => request(app)[method](`/api/v2/works/${id}${path}`).set(who.auth)
const shown = async () => {
  const w = await loadWork(id)
  const e = await effectiveBook(id, [])
  return { title: w.get('title'), description: w.get('description'), ids: w.get('externalIds') ?? {}, authors: e.authors, series: e.series, publisher: e.publisher, genres: e.genres, tags: await workTags(id) }
}

beforeEach(async () => {
  const added = await addWork(sequelize, { title: 'Salt and Lantern', contributors: [{ name: 'Ivo Marsh', role: 'author' }] })
  id = added.get('id') as string
  await Edition.create({ workId: id, format: 'ebook', publisher: 'Old Press' })
})

it('puts a book back as it was before a wrong match, then before the edit', async () => {
  const first = await shown()
  await call('patch', '/metadata').send({ subtitle: 'A tale', genres: ['Sea stories'] }).expect(200)
  const edited = await shown()
  await applyMatch(id, { provider: 'test.books', title: 'Another Book', authors: ['Someone Else'], description: 'Wrong.', publisher: 'Wrong Press', subjects: ['Cooking'], series: [{ name: 'Wrong Series', position: '4' }], externalIds: { wrong: '9' }, confidence: 1 } as never, [], 'undo-admin')
  expect((await shown()).title).toBe('Another Book')

  const list = await call('get', '/metadata/changes').expect(200)
  expect(list.body.changes).toMatchObject([
    { kind: 'match', by: 'undo-admin', from: 'test.books' },
    { kind: 'edit', by: 'undo-admin' }
  ])
  expect(list.body.changes[0].fields).toEqual(expect.arrayContaining(['title', 'authors', 'description', 'series']))
  expect(list.body.changes[1].fields.sort()).toEqual(['genres', 'subtitle'])

  await call('post', '/metadata/undo').send({ id: list.body.changes[0].id }).expect(200)
  expect(await shown()).toEqual(edited)
  expect((await loadWork(id)).get('seriesLinks')).toEqual([])

  const next = await call('post', '/metadata/undo').send({ id: list.body.changes[1].id }).expect(200)
  expect(await shown()).toEqual(first)
  expect(next.body.changes).toEqual([])
})

it('puts the shelf numbers back too', async () => {
  const numbers = async () => {
    const w = await loadWork(id)
    return [w.get('ddc'), w.get('lcc'), w.get('lccSort')]
  }
  await call('patch', '/metadata').send({ ddc: '823.912', lcc: 'PR6045 .O72' }).expect(200)
  const before = await numbers()
  expect(before.slice(0, 2)).toEqual(['823.912', 'PR6045 .O72'])
  await call('patch', '/metadata').send({ ddc: '510', lcc: 'QA76' }).expect(200)
  expect(await numbers()).not.toEqual(before)
  const { changes } = (await call('get', '/metadata/changes')).body
  expect(changes[0].fields.sort()).toEqual(['ddc', 'lcc'])
  await call('post', '/metadata/undo').send({ id: changes[0].id }).expect(200)
  expect(await numbers()).toEqual(before)
})

it('only undoes the latest change, and says so when there is a newer one', async () => {
  await editBook(id, { title: 'One' }, [])
  await editBook(id, { title: 'Two' }, [])
  const { changes } = (await call('get', '/metadata/changes')).body
  const late = await call('post', '/metadata/undo').send({ id: changes[1].id })
  expect(late.status).toBe(409)
  expect((await shown()).title).toBe('Two')
})

it('keeps no record of a save that changed nothing, and no more than twenty', async () => {
  await editBook(id, { title: 'Salt and Lantern' }, [])
  await editBook(id, { title: 'Salt and Lantern' }, [])
  expect((await call('get', '/metadata/changes')).body.changes.length).toBeLessThan(2)
  for (let i = 0; i < 23; i++) await editBook(id, { title: `Try ${i}` }, [])
  expect((await call('get', '/metadata/changes')).body.changes).toHaveLength(20)
})

it('leaves a cover picked since alone', async () => {
  await editBook(id, { title: 'One' }, [])
  await setOverride('work', id, 'coverUrl', 'https://img.example/new.jpg')
  const { changes } = (await call('get', '/metadata/changes')).body
  await call('post', '/metadata/undo').send({ id: changes[0].id }).expect(200)
  expect((await effectiveBook(id, [])).coverUrl).toBe('https://img.example/new.jpg')
})

it('is for admins', async () => {
  await call('get', '/metadata/changes', reader).expect(403)
  await call('post', '/metadata/undo', reader).send({}).expect(403)
})

it('still undoes when an edition has gone since', async () => {
  await editBook(id, { publisher: 'New Press' }, [])
  await Edition.destroy({ where: { workId: id } })
  const { changes } = (await call('get', '/metadata/changes')).body
  await call('post', '/metadata/undo').send({ id: changes[0].id }).expect(200)
})
