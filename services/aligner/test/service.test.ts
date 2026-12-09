import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { AlignerService } from '../src/service.js'
import { keeperEpub, wav } from './fixtures.js'

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-stalign.mjs')

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bnx-aligner-'))
  const epubPath = path.join(dir, 'keeper.epub')
  writeFileSync(epubPath, keeperEpub())
  const audioPaths = [1, 2].map((n) => {
    const p = path.join(dir, `keeper-0${n}.wav`)
    writeFileSync(p, wav(10))
    return p
  })
  const log = path.join(dir, 'calls.log')
  writeFileSync(log, '')
  process.env.FAKE_STALIGN_LOG = log
  const service = () => new AlignerService({ workDir: path.join(dir, 'work'), stalign: { bin: fake, node: process.execPath }, token: 'secret' })
  return { dir, epubPath, audioPaths, log, service }
}

afterEach(() => {
  delete process.env.FAKE_STALIGN_DELAY
  delete process.env.FAKE_STALIGN_FAIL
})

describe('alignment service', () => {
  it('runs every stage and returns the sync map with sentence text', async () => {
    const { epubPath, audioPaths, service } = setup()
    const s = service()
    s.submit({ id: 'book-1', epubPath, audioPaths, language: 'en' })
    await s.idle()
    expect(s.status('book-1')).toMatchObject({ status: 'done', progress: 1, error: null })
    const { map, markup } = s.result('book-1')!
    expect(map.model).toBe('quartznet15x5')
    expect(map.tracks.map((t) => t.name)).toEqual(['0001.wav', '0002.wav'])
    expect(map.sentences).toHaveLength(10)
    expect(map.sentences[0]).toMatchObject({ id: 'c1-s0', href: 'OEBPS/c1.xhtml', text: 'Chapter One', track: 0, start: 0, kind: 'matched' })
    expect(map.sentences[1]).toMatchObject({ text: 'The lighthouse keeper woke before the sun.', kind: 'interpolated' })
    expect(map.sentences[5]).toMatchObject({ id: 'c2-s0', track: 1 })
    expect(map.chapters.map((c) => [c.href, c.title, c.score])).toEqual([
      ['OEBPS/c1.xhtml', 'Chapter 1', 90],
      ['OEBPS/c2.xhtml', 'Chapter 2', 90]
    ])
    expect(map.stats).toMatchObject({ sentences: 10, matched: 8, interpolated: 2, unread: 0 })
    expect(Object.keys(markup)).toEqual(['OEBPS/c1.xhtml', 'OEBPS/c2.xhtml'])
    expect(markup['OEBPS/c1.xhtml']).toContain('id="c1-s1"')
  })

  it('resumes from the first unfinished stage after a failure or restart', async () => {
    const { epubPath, audioPaths, log, service } = setup()
    process.env.FAKE_STALIGN_FAIL = 'align'
    const first = service()
    first.submit({ id: 'book-2', epubPath, audioPaths, language: 'en' })
    await first.idle()
    expect(first.status('book-2')).toMatchObject({ status: 'failed', stage: 'align' })
    expect(first.status('book-2')!.error).toContain('fake align failure')
    delete process.env.FAKE_STALIGN_FAIL
    // A new process (as after a restart) with the same request skips the finished stages.
    const second = service()
    second.submit({ id: 'book-2', epubPath, audioPaths, language: 'en' })
    await second.idle()
    expect(second.status('book-2')!.status).toBe('done')
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['emit', 'markup', 'align', 'align'])
  })

  it('starts over when the inputs change under the same id', async () => {
    const { epubPath, audioPaths, log, service } = setup()
    const s = service()
    s.submit({ id: 'book-3', epubPath, audioPaths, language: 'en' })
    await s.idle()
    writeFileSync(audioPaths[1], wav(12))
    const again = service()
    again.submit({ id: 'book-3', epubPath, audioPaths, language: 'en' })
    await again.idle()
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['emit', 'markup', 'align', 'emit', 'markup', 'align'])
  })

  it('cancels a running job', async () => {
    const { epubPath, audioPaths, service } = setup()
    process.env.FAKE_STALIGN_DELAY = '5000'
    const s = service()
    s.submit({ id: 'book-4', epubPath, audioPaths, language: 'en' })
    await new Promise((r) => setTimeout(r, 200))
    expect(s.status('book-4')!.status).toBe('running')
    expect(s.cancel('book-4')).toBe(true)
    await s.idle()
    expect(s.status('book-4')!.status).toBe('cancelled')
  })

  it('serves the HTTP contract with a token', async () => {
    const { epubPath, audioPaths, service } = setup()
    const s = service()
    const server = await s.listen(0, '127.0.0.1')
    const { port } = server.address() as { port: number }
    const base = `http://127.0.0.1:${port}`
    const auth = { Authorization: 'Bearer secret', 'Content-Type': 'application/json' }
    try {
      expect((await fetch(`${base}/health`)).status).toBe(200)
      expect((await fetch(`${base}/jobs/x`)).status).toBe(401)
      const bad = await fetch(`${base}/jobs`, { method: 'POST', headers: auth, body: JSON.stringify({ id: 'b5', epubPath: '/nope.epub', audioPaths: ['/nope.mp3'] }) })
      expect(bad.status).toBe(400)
      const created = await fetch(`${base}/jobs`, { method: 'POST', headers: auth, body: JSON.stringify({ id: 'b5', epubPath, audioPaths, language: 'en-GB' }) })
      expect(created.status).toBe(202)
      expect((await fetch(`${base}/jobs/b5/result`, { headers: auth })).status).toBe(409)
      await s.idle()
      const status = await (await fetch(`${base}/jobs/b5`, { headers: auth })).json()
      expect(status).toMatchObject({ id: 'b5', status: 'done' })
      const result = await (await fetch(`${base}/jobs/b5/result`, { headers: auth })).json()
      expect(result.map.language).toBe('en-GB')
      expect((await fetch(`${base}/jobs/b5`, { method: 'DELETE', headers: auth })).status).toBe(200)
      expect((await fetch(`${base}/jobs/b5`, { headers: auth })).status).toBe(404)
    } finally {
      server.close()
    }
  })
})
