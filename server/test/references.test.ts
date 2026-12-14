import { writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { ingestLocalReferenceFeed } from '../src/importers/references.js'
import { Library, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let db: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
let libraryId: string
let libraryFolder: string

beforeAll(async () => {
  db = await freshDatabase()
  app = createApp(db)
  admin = await userWithToken('reference-admin')
  guest = await userWithToken('reference-guest', 'guest')
  libraryFolder = tempDir('references')
  libraryId = (await Library.create({ name: 'References', type: 'books', folders: [libraryFolder] })).get('id') as string
})
afterAll(() => db.close())

describe('publication imports', () => {
  it('previews local articles without writing, creates a readable edition and rejects a changed replay', async () => {
    const source = { format: 'wallabag', libraryId, content: JSON.stringify([{ title: 'The Shoreline Article', url: 'https://example.com/shore', content: '<p>Source text.</p>', published_by: ['A. Writer'] }]) }
    await request(app).post('/api/v2/references/preview').set(guest.auth).send(source).expect(403)
    const preview = await request(app).post('/api/v2/references/preview').set(admin.auth).send(source).expect(200)
    expect(preview.body.rows[0]).toMatchObject({ status: 'ready', title: 'The Shoreline Article', url: 'https://example.com/shore' })
    expect(await Work.count()).toBe(0)
    const payload = { ...source, selection: [0] }
    const saved = await request(app).post('/api/v2/references/import').set(admin.auth).send(payload).expect(200)
    expect(saved.body.rows[0].status).toBe('added')
    const id = saved.body.rows[0].workId
    const detail = await request(app).get(`/api/v2/works/${id}`).set(admin.auth).expect(200)
    expect(detail.body.editions[0].holdings[0].files[0].format).toBe('epub')
    expect((await request(app).post('/api/v2/references/import').set(admin.auth).send(payload)).body.rows[0].status).toBe('existing')
    const changed = await request(app).post('/api/v2/references/preview').set(admin.auth).send({ ...source, content: source.content.replace('Source text.', 'Changed text.') })
    expect(changed.body.rows[0].status).toBe('conflict')
    expect(await Work.count()).toBe(1)
  })

  it('previews RSS and RIS records while retaining source URLs and attribution', async () => {
    const rss = { format: 'rss', libraryId, content: '<rss><channel><item><title>Issue One</title><link>https://example.com/issue</link><description>Local feed copy</description></item></channel></rss>' }
    const ris = { format: 'ris', libraryId, content: 'TY  - JOUR\nTI  - Citation title\nAU  - Chen, A\nDO  - 10.1234/example\nER  - ' }
    expect((await request(app).post('/api/v2/references/preview').set(admin.auth).send(rss)).body.rows[0]).toMatchObject({ title: 'Issue One', url: 'https://example.com/issue' })
    expect((await request(app).post('/api/v2/references/preview').set(admin.auth).send(ris)).body.rows[0]).toMatchObject({ title: 'Citation title', authors: ['Chen, A'], doi: '10.1234/example' })
  })

  it('replays a local feed and leaves previously imported issues alone', async () => {
    const prefix = '<rss><channel><item><title>Local feed issue</title><link>https://example.com/local-issue</link><description>'
    const suffix = '</description></item></channel></rss>'
    const fixture = path.join(libraryFolder, 'local-feed.rss')
    writeFileSync(fixture, prefix + 'First edition' + suffix)
    expect(await ingestLocalReferenceFeed(libraryId, 'local-feed.rss')).toMatchObject({ added: 1, conflicts: 0 })
    expect(await ingestLocalReferenceFeed(libraryId, 'local-feed.rss')).toMatchObject({ added: 0, skipped: 1 })
    writeFileSync(fixture, prefix + 'Changed source' + suffix)
    expect(await ingestLocalReferenceFeed(libraryId, 'local-feed.rss')).toMatchObject({ added: 0, conflicts: 1 })
    await expect(ingestLocalReferenceFeed(libraryId, fixture)).rejects.toThrow(/local RSS/)
  })
})
