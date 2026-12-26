import request from 'supertest'
import { expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { exposition } from '../src/api/metrics.js'
import { newApiKey } from '../src/auth/index.js'
import { addWork } from '../src/library/catalog.js'
import { ApiKey, Job, Library } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)

it('gives an admin key the counts, with no titles or names of people', async () => {
  const lib = await Library.create({ name: 'The "Study"', type: 'books', folders: ['/books'] })
  await addWork(sequelize, { title: 'Secret Title', editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [{ path: '/books/a.epub', size: 1200 }] }] }] })
  await addWork(sequelize, { title: 'Second', editions: [{ format: 'audiobook' }] })
  await Job.create({ type: 'library.scan', payload: {}, status: 'failed' })
  const admin = await userWithToken('someone')
  const { key, prefix, keyHash } = newApiKey()
  await ApiKey.create({ userId: admin.id, name: 'Monitoring', prefix, keyHash, readOnly: true })

  const res = await request(app).get('/metrics').set('Authorization', `Bearer ${key}`).expect(200)
  expect(res.headers['content-type']).toContain('text/plain')
  const lines = res.text.split('\n')
  for (const line of [
    'biblionox_books 2',
    'biblionox_editions{format="ebook"} 1',
    'biblionox_editions{format="audiobook"} 1',
    `biblionox_library_books{library="The \\"Study\\"",type="books",id="${lib.get('id')}"} 1`,
    'biblionox_files 1',
    'biblionox_files_bytes 1200',
    'biblionox_users 1',
    'biblionox_jobs{status="failed"} 1',
    'biblionox_jobs{status="running"} 0'
  ]) expect(lines).toContain(line)
  expect(res.text).not.toMatch(/Secret Title|someone/)
  // Every line is one the format allows, and every metric is described.
  for (const l of lines.filter(Boolean)) expect(l).toMatch(/^(# (HELP|TYPE) \w+ .+|\w+(\{(\w+="([^"\\]|\\.)*",?)*\})? -?[\d.e+-]+)$/)
})

it('tells libraries with the same name apart', async () => {
  const twins = await Library.bulkCreate([1, 2].map((n) => ({ name: 'Twin', type: 'books', folders: [`/twin${n}`] })))
  const { auth } = await userWithToken('counter')
  // Its own app, since counts are kept for a few seconds.
  const text = (await request(createApp(sequelize)).get('/metrics').set(auth).expect(200)).text
  const series = text.split('\n').filter((l) => l.startsWith('biblionox_library_books{') && l.includes('"Twin"')).map((l) => l.split('} ')[0])
  expect(series).toHaveLength(2)
  expect(new Set(series).size).toBe(2)
  await Library.destroy({ where: { id: twins.map((l) => l.get('id') as string) } })
})

it('is closed to everyone else', async () => {
  await request(app).get('/metrics').expect(401)
  const member = await userWithToken('member', 'user')
  await request(app).get('/metrics').set(member.auth).expect(403)
})

it('escapes labels', () => {
  expect(exposition([{ name: 'a', help: 'b', type: 'gauge', values: [{ labels: { l: 'x\n"\\' }, value: 1 }] }])).toBe('# HELP a b\n# TYPE a gauge\na{l="x\\n\\"\\\\"} 1\n')
})
