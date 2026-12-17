import { writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { Edition, Holding, User } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
})
afterAll(() => sequelize.close())

describe('audiobook feeds for podcast apps', () => {
  it('makes a private feed that plays in a podcast app and stops when asked', async () => {
    const dir = tempDir('feeds')
    const tracks = ['01 Opening.mp3', '02 Middle.mp3'].map((n) => path.join(dir, n))
    tracks.forEach((t, i) => writeFileSync(t, `audio ${i}`))
    writeFileSync(path.join(dir, 'book.epub'), 'x')
    const work = await addWork(sequelize, {
      title: 'Salt & Starlight',
      description: '<p>A <b>voyage</b>.</p>',
      contributors: [{ name: 'Mira Vale', role: 'author' }],
      editions: [
        { format: 'audiobook', holdings: [{ kind: 'local', files: tracks.map((p, i) => ({ path: p, size: 7, trackIndex: i + 1, durationSec: 61 })) }] },
        { format: 'ebook', holdings: [{ kind: 'local', files: [{ path: path.join(dir, 'book.epub') }] }] }
      ]
    })
    const holdings = await Holding.findAll({ include: [{ model: Edition, as: 'edition', where: { workId: work.get('id') } }] })
    const audio = holdings.find((h) => (h.get('edition') as Edition).get('format') === 'audiobook')!
    const ebook = holdings.find((h) => h !== audio)!
    const me = await userWithToken('listener', 'user')

    await request(app).post(`/api/v2/works/${work.get('id')}/feeds`).set(me.auth).send({ holdingId: ebook.get('id') }).expect(400)
    const made = await request(app).post(`/api/v2/works/${work.get('id')}/feeds`).set(me.auth).send({ holdingId: audio.get('id') }).expect(201)
    const url = new URL(made.body.url)
    const rss = await request(app).get(url.pathname).expect(200)
    expect(rss.headers['content-type']).toContain('application/rss+xml')
    expect(rss.text).toContain('<title>Salt &amp; Starlight</title>')
    expect(rss.text).toContain('<itunes:author>Mira Vale</itunes:author>')
    expect(rss.text).toContain('<description>A voyage.</description>')
    const enclosures = [...rss.text.matchAll(/<enclosure url="([^"]+)" length="7" type="audio\/mpeg"\/>/g)].map((m) => new URL(m[1]).pathname)
    expect(enclosures).toHaveLength(2)
    expect((await request(app).get(enclosures[1]).expect(200)).body.toString()).toBe('audio 1')
    // A wrong key, and the signed-in API without a sign-in, get nothing.
    await request(app).get(url.pathname.replace(/feeds\/[^/]+/, 'feeds/nope')).expect(404)
    await request(app).get(`/api/v2/works/${work.get('id')}/feeds`).expect(401)

    const list = await request(app).get(`/api/v2/works/${work.get('id')}/feeds`).set(me.auth).expect(200)
    expect(list.body.feeds).toHaveLength(1)
    expect(list.body.feeds[0].lastUsedAt).toBeTruthy()

    // Losing downloads stops the feed; so does stopping it.
    await User.update({ canDownload: false }, { where: { id: me.id } })
    await request(app).get(url.pathname).expect(404)
    await User.update({ canDownload: true }, { where: { id: me.id } })
    await request(app).get(url.pathname).expect(200)
    await request(app).delete(`/api/v2/feeds/${list.body.feeds[0].id}`).set(me.auth).expect(204)
    await request(app).get(url.pathname).expect(404)
  })
})
