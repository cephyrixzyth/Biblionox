import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PodcastEpisode } from '../src/model/index.js'
import { episodeChapters, episodeTranscript, joinCues, parseChapters, parseTranscript } from '../src/podcasts/extras.js'
import { freshDatabase, tempDir } from './helpers.js'

describe('chapters files', () => {
  it('reads titles, times and links, in order, leaving out picture changes', () => {
    const body = JSON.stringify({
      version: '1.2.0',
      chapters: [
        { startTime: 60.5, title: 'Tides &amp; <b>tea</b>', url: 'https://x.test/tides' },
        { startTime: 0, title: 'Hello', endTime: 50 },
        { startTime: 30, title: 'A picture', toc: false },
        { startTime: 90, url: 'javascript:alert(1)' },
        { startTime: 'soon', title: 'Broken' },
        null
      ]
    })
    expect(parseChapters(body)).toEqual([
      { title: 'Hello', start: 0, end: 50 },
      { title: 'Tides & tea', start: 60.5, end: 90, url: 'https://x.test/tides' },
      { title: '3', start: 90, end: null }
    ])
    expect(parseChapters('{}')).toEqual([])
    expect(() => parseChapters('<html>')).toThrow()
  })
})

describe('transcripts', () => {
  it('reads WebVTT with voices, settings and notes', () => {
    const vtt = '\uFEFFWEBVTT - A show\r\n\r\nNOTE made by hand\r\n\r\n1\r\n00:00.000 --> 00:02.500 align:start\r\n<v Ada>Good evening,\r\n\r\n00:02.500 --> 00:04.000\r\nand welcome.\r\n\r\n01:00:05.000 --> 01:00:06.000\r\n<v.loud Bo Lee>Hi &lt;all&gt;!'
    expect(parseTranscript(vtt)).toEqual([
      { start: 0, end: 4, speaker: 'Ada', text: 'Good evening, and welcome.' },
      { start: 3605, end: 3606, speaker: 'Bo Lee', text: 'Hi <all>!' }
    ])
  })

  it('reads SRT', () => {
    expect(parseTranscript('1\n00:00:01,000 --> 00:00:02,000\nOne.\n\n2\n00:00:02,000 --> 00:00:03,250\nTwo\nlines.\n')).toEqual([
      { start: 1, end: 2, text: 'One.' },
      { start: 2, end: 3.25, text: 'Two lines.' }
    ])
  })

  it('reads JSON, where words often come one at a time', () => {
    const segments = [
      { speaker: 'Ada', startTime: 0.5, endTime: 0.8, body: 'The' },
      { speaker: 'Ada', startTime: 0.8, endTime: 1.2, body: 'tide.' },
      { speaker: 'Bo', startTime: 1.2, endTime: 2, body: 'Yes' }
    ]
    expect(parseTranscript(JSON.stringify({ version: '1.0.0', segments }))).toEqual([
      { start: 0.5, end: 1.2, speaker: 'Ada', text: 'The tide.' },
      { start: 1.2, end: 2, speaker: 'Bo', text: 'Yes' }
    ])
  })

  it('reads HTML and plain text as paragraphs without times, never as markup', () => {
    expect(parseTranscript('<!doctype html><html><head><title>T</title><style>p{}</style></head><body><p>One <i>two</i></p><script>x()</script><p>Three</p></body></html>')).toEqual([
      { start: null, end: null, text: 'One two' },
      { start: null, end: null, text: 'Three' }
    ])
    expect(parseTranscript('First line\nstill first\n\nSecond')).toEqual([
      { start: null, end: null, text: 'First line still first' },
      { start: null, end: null, text: 'Second' }
    ])
  })

  it('starts a new piece after a pause', () => {
    expect(joinCues([{ start: 0, end: 1, text: 'and' }, { start: 9, end: 10, text: 'then' }])).toHaveLength(2)
  })
})

describe('fetching', () => {
  let hits = 0
  let up = true
  let url = ''
  const server = createServer((req, res) => {
    hits++
    if (!up) return void res.writeHead(500).end()
    if (req.url === '/huge') return void res.end(Buffer.alloc(11 * 1024 * 1024, 'a'))
    if (req.url!.startsWith('/c')) return void res.end(JSON.stringify({ chapters: [{ startTime: 0, title: 'Hello' }] }))
    res.end('Just words')
  })
  let sequelize: Awaited<ReturnType<typeof freshDatabase>>
  beforeAll(async () => {
    process.env.CACHE_DIR = tempDir('podcast-cache')
    sequelize = await freshDatabase()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    delete process.env.CACHE_DIR
    await new Promise((resolve) => server.close(resolve))
    await sequelize.close()
  })
  beforeEach(() => {
    hits = 0
    up = true
  })
  const episode = (more: object) => PodcastEpisode.build({ podcastId: '00000000-0000-4000-8000-000000000001', guid: 'g', guidHash: 'h', title: 'E', ...more })

  it('keeps a copy, so the show’s site is asked once', async () => {
    const e = episode({ chaptersUrl: `${url}/c1`, transcriptUrl: `${url}/t1` })
    expect(await episodeChapters(e)).toEqual([{ title: 'Hello', start: 0, end: null }])
    expect(await episodeTranscript(e)).toEqual([{ start: null, end: null, text: 'Just words' }])
    up = false
    expect(await episodeChapters(e)).toHaveLength(1)
    expect(await episodeTranscript(e)).toHaveLength(1)
    expect(hits).toBe(2)
  })

  it('has no chapters when the site is down, says why a transcript is missing, and refuses huge files', async () => {
    up = false
    expect(await episodeChapters(episode({ chaptersUrl: `${url}/c2` }))).toEqual([])
    await expect(episodeTranscript(episode({ transcriptUrl: `${url}/t2` }))).rejects.toThrow('500')
    up = true
    await expect(episodeTranscript(episode({ transcriptUrl: `${url}/huge` }))).rejects.toThrow('too large')
    expect(await episodeChapters(episode({}))).toEqual([])
    expect(await episodeTranscript(episode({}))).toEqual([])
  })
})
