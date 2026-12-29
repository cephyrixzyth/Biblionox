import { afterAll, beforeAll, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { parseFeed } from '../src/podcasts/feed.js'
import { freshDatabase, userWithToken } from './helpers.js'

const XML = `<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>Tide</title>
<podcast:funding url="https://example.org/give">Keep us &lt;b&gt;afloat&lt;/b&gt;</podcast:funding><podcast:funding url="javascript:alert(1)">No</podcast:funding><podcast:funding url="https://example.org/shop"/>
<podcast:person href="https://example.org/ana" img="https://example.org/a.jpg">Ana Sea</podcast:person>
<item><title>One</title><guid>1</guid><podcast:person role="guest" href="ftp://x">Bo Reef</podcast:person><podcast:person group="visuals" role="Cover Art Designer">Cy</podcast:person><podcast:person> </podcast:person><enclosure url="https://example.org/1.mp4" type="video/mp4" length="1"/></item>
<item><title>Two</title><guid>2</guid><enclosure url="https://example.org/2.mp3" type="audio/mpeg" length="1"/></item>
</channel></rss>`

it('reads who is in a show and how to support it', () => {
  const { show, episodes } = parseFeed(XML, 'https://example.org/feed')
  expect(show.people).toEqual([{ name: 'Ana Sea', role: 'host', url: 'https://example.org/ana' }])
  expect(show.funding).toEqual([
    { url: 'https://example.org/give', text: 'Keep us afloat' },
    { url: 'https://example.org/shop', text: null }
  ])
  expect(episodes.find((e) => e.guid === '1')!.people).toEqual([
    { name: 'Bo Reef', role: 'guest', url: null },
    { name: 'Cy', role: 'cover art designer', url: null }
  ])
  expect(episodes.find((e) => e.guid === '2')!.people).toEqual([])
})

const sequelize = await freshDatabase()
const app = createApp(sequelize)
let server: Server
let feed = ''
beforeAll(async () => {
  server = createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'application/rss+xml' }).end(XML))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  feed = `http://127.0.0.1:${(server.address() as AddressInfo).port}/feed`
})
afterAll(async () => {
  server.close()
  await sequelize.close()
})

it('keeps them, and says which episodes are video', async () => {
  const { auth } = await userWithToken('ana', 'user')
  const show = (await request(app).post('/api/v2/podcasts').set(auth).send({ feedUrl: feed })).body
  const { body } = await request(app).get(`/api/v2/podcasts/${show.id}`).set(auth).expect(200)
  expect(body.funding).toHaveLength(2)
  expect(body.people[0].name).toBe('Ana Sea')
  const by = (title: string) => body.episodes.find((e: { title: string }) => e.title === title)
  expect(by('One')).toMatchObject({ video: true, people: [{ name: 'Bo Reef' }, { name: 'Cy' }] })
  expect(by('Two')).toMatchObject({ video: false, people: [] })
})
