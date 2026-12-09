import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AlignerService } from '../src/service.js'
import { CHAPTERS, keeperEpub } from './fixtures.js'

// The real thing: speech made with espeak-ng, aligned by the real aligner and speech model.
// Runs when STALIGN_BIN points at the aligner program (the CI "Read-along alignment" job does this).
const bin = process.env.STALIGN_BIN

describe.runIf(!!bin)('real alignment', () => {
  it('aligns a spoken fixture book sentence by sentence', { timeout: 600_000 }, async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bnx-real-align-'))
    const epubPath = path.join(dir, 'keeper.epub')
    writeFileSync(epubPath, keeperEpub())
    const audioPaths = CHAPTERS.map((c, i) => {
      const wavPath = path.join(dir, `ch${i + 1}.wav`)
      execFileSync('espeak-ng', ['-v', 'en-us', '-s', '150', '-w', wavPath, `${c.title}. ${c.text}`])
      // Two different formats, as real audiobooks mix them.
      const out = path.join(dir, i === 0 ? 'keeper-01.mp3' : 'keeper-02.m4a')
      execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', wavPath, ...(i === 0 ? ['-c:a', 'libmp3lame', '-b:a', '64k'] : ['-c:a', 'aac', '-b:a', '64k']), out])
      return out
    })
    const service = new AlignerService({
      workDir: path.join(dir, 'work'),
      stalign: { bin: bin!, node: process.env.STALIGN_NODE || undefined },
      device: 'cpu',
      log: (l) => console.log(l)
    })
    service.submit({ id: 'keeper', epubPath, audioPaths, language: 'en' })
    await service.idle()
    expect(service.status('keeper')).toMatchObject({ status: 'done', error: null })
    const { map, markup } = service.result('keeper')!

    const expected = CHAPTERS.flatMap((c) => [c.title, ...c.text.split(/(?<=\.) /)])
    expect(map.sentences.map((s) => s.text)).toEqual(expected)
    expect(map.stats.matched).toBeGreaterThanOrEqual(expected.length - 1)
    expect(map.tracks.every((t) => (t.duration ?? 0) > 5)).toBe(true)
    for (const [i, s] of map.sentences.entries()) {
      expect(s.track).toBe(s.href.endsWith('c1.xhtml') ? 0 : 1)
      expect(s.end).toBeGreaterThan(s.start)
      const prev = map.sentences[i - 1]
      if (prev && prev.track === s.track) expect(s.start).toBeGreaterThanOrEqual(prev.start)
    }
    // Longer sentences take longer to say: the 15-word one outlasts the 7-word one.
    const long = map.sentences.find((s) => s.text.startsWith('A single gull'))!
    const short = map.sentences.find((s) => s.text.startsWith('Outside'))!
    expect(long.end - long.start).toBeGreaterThan(short.end - short.start)
    expect(Object.keys(markup)).toEqual(expect.arrayContaining(['OEBPS/c1.xhtml', 'OEBPS/c2.xhtml']))
    expect(Object.keys(markup)).not.toContain('mimetype')
  })
})
