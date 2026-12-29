import { ApiError, BiblionoxClient, forReading } from '@biblionox/api-client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { matches } from '../src/components/CommandPalette'
import { AnnotationStore } from '../src/lib/annotations'
import { flushQueue, progressSaver } from '../src/lib/progress'
import { buildTimeline, chapterAt, formatTime, locate } from '../src/player/timeline'
import { contentBox, fractionOf, pageNames, spreadOf, spreads } from '../src/readers/comic'
import { pickFile } from '../src/readers/ReaderPage'
import { pageFromLocator } from '../src/readers/PdfReader'
import { href, parseRoute } from '../src/router'

beforeEach(() => localStorage.clear())

describe('comic layout', () => {
  it('orders pages naturally and skips hidden files', () => {
    expect(pageNames(['p10.jpg', 'p2.jpg', 'p1.png', '__MACOSX/p1.jpg', '.thumb.jpg', 'info.xml'])).toEqual(['p1.png', 'p2.jpg', 'p10.jpg'])
  })

  it('pairs pages, with the cover alone in shifted mode and wide pages alone', () => {
    expect(spreads(5, 'single')).toEqual([[0], [1], [2], [3], [4]])
    expect(spreads(5, 'double')).toEqual([[0, 1], [2, 3], [4]])
    expect(spreads(5, 'shifted')).toEqual([[0], [1, 2], [3, 4]])
    expect(spreads(6, 'double', new Set([2]))).toEqual([[0, 1], [2], [3, 4], [5]])
    expect(spreadOf(spreads(5, 'shifted'), 4)).toBe(2)
    expect(fractionOf(2, 3)).toBe(1)
    expect(fractionOf(0, 1)).toBe(1)
  })

  it('finds the content inside plain borders', () => {
    const w = 10
    const h = 10
    const data = new Uint8ClampedArray(w * h * 4).fill(255)
    for (let y = 2; y < 8; y++)
      for (let x = 3; x < 7; x++) {
        const i = (y * w + x) * 4
        data[i] = data[i + 1] = data[i + 2] = 0
      }
    // Allow trimming up to half so the test image's wide borders count.
    expect(contentBox(data, w, h, 24, 0.5)).toEqual({ x: 3, y: 2, width: 4, height: 6 })
    // The default limit keeps at most 20% off each side.
    expect(contentBox(data, w, h).x).toBe(2)
  })
})

describe('audiobook timeline', () => {
  const file = (i: number, dur: number, chapters: { title: string; start: number; end: number }[] | null = null) => ({
    id: String(i),
    name: `Part ${i}.mp3`,
    format: 'mp3',
    mime: 'audio/mpeg',
    size: 1,
    trackIndex: i,
    durationSec: dur,
    chapters,
    url: `/api/v2/files/${i}`
  })

  it('lays tracks end to end and finds positions', () => {
    const tl = buildTimeline([file(2, 50), file(1, 100, [{ title: 'One', start: 0, end: 60 }, { title: 'Two', start: 60, end: 100 }])])
    expect(tl.duration).toBe(150)
    expect(tl.chapters.map((c) => c.title)).toEqual(['One', 'Two', 'Part 2'])
    expect(locate(tl, 120)).toEqual({ index: 1, offset: 20 })
    expect(chapterAt(tl, 70)).toBe(1)
    expect(formatTime(3725)).toBe('1:02:05')
    expect(formatTime(65)).toBe('1:05')
  })
})

describe('routing and readers', () => {
  it('parses hash routes', () => {
    expect(parseRoute(href.work('a b'))).toEqual({ name: 'work', id: 'a b' })
    expect(parseRoute(href.read('w', 'h'))).toEqual({ name: 'read', workId: 'w', holdingId: 'h' })
    expect(parseRoute(href.read('w', 'h', true))).toEqual({ name: 'read', workId: 'w', holdingId: 'h', readAlong: true })
    expect(parseRoute('')).toEqual({ name: 'home' })
    expect(parseRoute('#/health')).toEqual({ name: 'page', page: 'health' })
  })

  it('picks a readable file and parses page locators', () => {
    const f = (format: string) => ({ id: format, name: `x.${format}`, format, mime: '', size: 1, trackIndex: null, durationSec: null, chapters: null, url: '' })
    expect(pickFile([f('pdf'), f('epub')])?.kind).toBe('epub')
    expect(pickFile([f('cbz')])?.kind).toBe('comic')
    expect(pickFile([f('cbr')])?.kind).toBe('comic')
    expect(pickFile([f('cb7'), f('pdf')])?.kind).toBe('comic')
    expect(pickFile([f('mp3')])).toBeNull()
    expect(pageFromLocator('page:12')).toBe(12)
    expect(pageFromLocator('epubcfi(/6/2)')).toBeNull()
  })

  it('opens CBR, CB7 and CBT as the CBZ the server makes', () => {
    const cbr = { id: 'c', name: 'Tides 01.cbr', format: 'cbr', mime: 'application/vnd.comicbook-rar', size: 9, trackIndex: null, durationSec: null, chapters: null, url: '/api/v2/files/c', readUrl: '/api/v2/files/c/cbz' }
    expect(forReading(cbr)).toMatchObject({ id: 'c', name: 'Tides 01.cbz', format: 'cbz', mime: 'application/vnd.comicbook+zip', size: null, url: '/api/v2/files/c/cbz' })
    const epub = { ...cbr, name: 'a.epub', format: 'epub', readUrl: undefined }
    expect(forReading(epub)).toBe(epub)
  })

  it('opens text and office documents as the EPUB the server makes', () => {
    const doc = { id: 'd', name: 'Essay.docx', format: 'docx', mime: 'x', size: 9, trackIndex: null, durationSec: null, chapters: null, url: '/api/v2/files/d', readUrl: '/api/v2/files/d/epub' }
    expect(forReading(doc)).toMatchObject({ name: 'Essay.epub', format: 'epub', mime: 'application/epub+zip', size: null, url: '/api/v2/files/d/epub' })
    expect(pickFile([doc])?.kind).toBe('epub')
    // A book in its own format comes before a document of it.
    expect(pickFile([doc, { ...doc, id: 'e', name: 'Essay.epub', format: 'epub', readUrl: undefined }])?.file.id).toBe('e')
  })

  it('matches palette commands on every word', () => {
    expect(matches('Theme: True black', 'black theme')).toBe(true)
    expect(matches('Library', 'lib x')).toBe(false)
  })
})

function client(handler: (method: string, path: string, body: unknown) => Response) {
  const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => handler(init.method ?? 'GET', url.pathname + url.search, init.body ? JSON.parse(String(init.body)) : undefined))
  return { c: new BiblionoxClient('http://test.invalid', 'tok', fetchImpl as unknown as typeof fetch), fetchImpl }
}

describe('annotations', () => {
  it('uses the server when it has the annotations API', async () => {
    const { c } = client((m, p) =>
      m === 'GET' && p.startsWith('/api/v2/annotations') ? Response.json({ annotations: [{ id: '1', locator: 'page:1' }] }) : new Response('', { status: 500 })
    )
    const store = new AnnotationStore(c, 'w1')
    expect(await store.list()).toHaveLength(1)
    expect(store.isLocal).toBe(false)
  })

  it('falls back to browser storage when the server has no annotations API', async () => {
    const { c } = client(() => Response.json({ error: 'Not found' }, { status: 404 }))
    const store = new AnnotationStore(c, 'w1')
    expect(await store.list()).toEqual([])
    expect(store.isLocal).toBe(true)
    const a = await store.add({ locator: 'page:3', kind: 'highlight', text: 'hi' })
    await store.update(a.id, { note: 'remember' })
    const again = new AnnotationStore(c, 'w1')
    const list = await again.list()
    expect(list).toHaveLength(1)
    expect(list[0].note).toBe('remember')
    await again.remove(a.id)
    expect(await again.list()).toEqual([])
  })

  it('sends notes kept in the browser once the server answers again', async () => {
    localStorage.clear()
    let up = false
    const sent: unknown[] = []
    const { c } = client((m, _p, body) => {
      if (!up) return new Response('', { status: 503 })
      if (m === 'POST') {
        sent.push(body)
        return Response.json({ id: 'server-1', ...(body as object) })
      }
      return Response.json({ annotations: [] })
    })
    const store = new AnnotationStore(c, 'w1')
    await store.list()
    const a = await store.add({ locator: 'page:3', kind: 'highlight', text: 'hi' })
    expect(a.id).not.toBe('server-1')
    up = true
    const list = await new AnnotationStore(c, 'w1').list()
    expect(list.map((x) => x.id)).toEqual(['server-1'])
    expect(sent).toHaveLength(1)
    // Nothing is left behind to be sent twice.
    expect(await new AnnotationStore(c, 'w1').list()).toEqual([])
  })

  it('surfaces permission errors instead of hiding them', async () => {
    const { c } = client(() => Response.json({ error: 'Forbidden' }, { status: 403 }))
    await expect(new AnnotationStore(c, 'w1').list()).rejects.toBeInstanceOf(ApiError)
  })
})

describe('progress', () => {
  it('queues progress while offline and sends the newest when back', async () => {
    let up = false
    const sent: unknown[] = []
    const { c } = client((_m, _p, body) => {
      if (!up) return new Response('', { status: 503 })
      sent.push(body)
      return Response.json({ at: 'now', fraction: 0 }, { status: 201 })
    })
    const saver = progressSaver(c, 'h1', 0)
    saver.update({ fraction: 0.1 })
    await saver.flush()
    saver.update({ fraction: 0.2 })
    await saver.flush()
    expect(JSON.parse(localStorage.getItem('biblionox.progressQueue')!)).toHaveLength(2)
    up = true
    await flushQueue(c)
    expect(sent).toHaveLength(1)
    expect((sent[0] as { fraction: number }).fraction).toBe(0.2)
    expect(JSON.parse(localStorage.getItem('biblionox.progressQueue')!)).toEqual([])
  })

  it('skips a place without a fraction, and one an earlier version queued', async () => {
    const sent: { holdingId: string; fraction: number }[] = []
    const { c } = client((_m, _p, body) => {
      sent.push(body as { holdingId: string; fraction: number })
      return Response.json({ at: 'now', fraction: 0 }, { status: 201 })
    })
    localStorage.setItem('biblionox.progressQueue', JSON.stringify([{ holdingId: 'h0', fraction: null, queuedAt: 'then' }]))
    const saver = progressSaver(c, 'h1', 60_000)
    saver.update({ fraction: Number.NaN, locator: 'first' })
    saver.update({ fraction: 0.4, locator: 'second' })
    await saver.flush()
    expect(sent).toMatchObject([{ holdingId: 'h1', fraction: 0.4 }])
    expect(JSON.parse(localStorage.getItem('biblionox.progressQueue')!)).toEqual([])
  })
})

describe('lists that load more', () => {
  it('adds the next page without repeating what a double click asked for twice', async () => {
    const { addPage } = await import('../src/lib/pages')
    const first = [{ id: 'a' }, { id: 'b' }]
    expect(addPage(first, [{ id: 'b' }, { id: 'c' }]).map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(addPage(first, [])).toEqual(first)
  })
})

describe('addresses typed by hand', () => {
  it('opens a search even when the address holds a stray percent sign', async () => {
    const { parseRoute } = await import('../src/router')
    expect(parseRoute('#/search/100%')).toEqual({ name: 'search', q: '100%' })
    expect(parseRoute('#/search/caf%C3%A9')).toEqual({ name: 'search', q: 'café' })
  })
})
