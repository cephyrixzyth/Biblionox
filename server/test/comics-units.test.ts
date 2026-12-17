import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Release } from '@biblionox/sdk'
import { describe, expect, it } from 'vitest'
import { DEFAULT_RULES, decide, parseRelease } from '../src/acquisition/release.js'
import { buildComicInfo, parseComicInfo } from '../src/comics/comicinfo.js'
import { fetchPage } from '../src/comics/download.js'
import { chooseReleases, mergePrefs, type ChapterRow } from '../src/comics/groups.js'
import { chapterLabel, paddedNumber, readChapterNumber, readRange } from '../src/comics/numbers.js'
import { isoWeek, shiftWeek, weekBounds } from '../src/comics/pull-list.js'
import { BASE_CHECK_MS, MAX_CHECK_MS, nextCheckAt, radarFor } from '../src/comics/radar.js'

const DAY = 86_400_000

describe('chapter numbers', () => {
  it('reads chapter numbers and volumes from names', () => {
    expect(readChapterNumber('Vol.2 Ch.14.5: The Bridge')).toEqual({ number: 14.5, text: '14.5', volume: '2' })
    expect(readChapterNumber('Chapter 7')).toMatchObject({ number: 7, text: '7' })
    expect(readChapterNumber('Episode 30 - Homecoming')).toMatchObject({ number: 30 })
    expect(readChapterNumber('Saga #012 (2013)')).toMatchObject({ number: 12, text: '12' })
    expect(readChapterNumber('Saga 054 (2018)')).toMatchObject({ number: 54 })
    expect(readChapterNumber('Ch. 3,5')).toMatchObject({ number: 3.5 })
    expect(readChapterNumber('Oneshot')).toEqual({ number: undefined, text: undefined, volume: undefined })
  })

  it('prefers the number the source gives, ignoring "unknown" markers', () => {
    expect(readChapterNumber('Chapter 7', 8).number).toBe(8)
    expect(readChapterNumber('Chapter 7', -1).number).toBe(7)
  })

  it('writes labels and padded file numbers', () => {
    expect(chapterLabel({ numberText: '14.5', volume: '2', name: 'x' })).toBe('Vol. 2 Ch. 14.5')
    expect(chapterLabel({ numberText: null, name: 'Oneshot' })).toBe('Oneshot')
    expect(paddedNumber('7')).toBe('007')
    expect(paddedNumber('14.5')).toBe('014.5')
  })

  it('reads the range a pack covers', () => {
    expect(readRange('Solo Leveling v01-14 (Digital)')).toEqual({ from: 1, to: 14, volumes: true })
    expect(readRange('Invincible #001-144 (2003-2018)')).toEqual({ from: 1, to: 144, volumes: false })
    expect(readRange('Berserk Ch. 1-50')).toEqual({ from: 1, to: 50, volumes: false })
    expect(readRange('Saga 001 - 054 (2012-2018)')).toEqual({ from: 1, to: 54, volumes: false })
    expect(readRange('Saga (2012-2018)')).toBeNull()
    expect(readRange('Saga #12')).toBeNull()
  })
})

describe('page downloads', () => {
  it('asks again when a page is briefly not found, and gives up when it stays missing', async () => {
    const asked: Record<string, number> = {}
    const server = createServer((req, res) => {
      const n = (asked[req.url!] = (asked[req.url!] ?? 0) + 1)
      if (req.url === '/late' && n > 1) return void res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      res.writeHead(req.url === '/private' ? 403 : 404).end()
    }).listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      expect((await fetchPage({ url: `${base}/late` }, undefined, [10, 10])).ext).toBe('png')
      await expect(fetchPage({ url: `${base}/gone` }, undefined, [10, 10])).rejects.toThrow('answered 404')
      await expect(fetchPage({ url: `${base}/private` }, undefined, [10, 10])).rejects.toThrow('answered 403')
      expect(asked).toEqual({ '/late': 2, '/gone': 3, '/private': 1 })
    } finally {
      server.close()
    }
  })
})

describe('ComicInfo.xml', () => {
  it('round-trips the fields it writes and escapes text', () => {
    const xml = buildComicInfo({
      Title: 'The Storm & the <Sea>',
      Series: 'Lighthouse',
      Number: '14.5',
      Volume: 2,
      Writer: 'Ada Brook',
      Translator: 'Group B',
      PageCount: 3,
      LanguageISO: 'en',
      Manga: 'YesAndRightToLeft',
      ScanInformation: 'Group B',
      StoryArc: 'Tides',
      StoryArcNumber: '1',
      Pages: [{ Image: 0, Type: 'FrontCover' }, { Image: 1 }, { Image: 2 }]
    })
    expect(xml).toContain('<Title>The Storm &amp; the &lt;Sea&gt;</Title>')
    // The schema fixes the order, and strict readers refuse a file that breaks it.
    expect([...xml.matchAll(/^ {2}<(\w+)/gm)].map((m) => m[1])).toEqual(['Title', 'Series', 'Number', 'Volume', 'Writer', 'Translator', 'PageCount', 'LanguageISO', 'Manga', 'ScanInformation', 'StoryArc', 'StoryArcNumber', 'Pages'])
    const back = parseComicInfo(xml)
    expect(back).toMatchObject({ Title: 'The Storm & the <Sea>', Series: 'Lighthouse', Number: '14.5', Volume: 2, PageCount: 3, Manga: 'YesAndRightToLeft', StoryArc: 'Tides' })
    expect(back?.Pages).toEqual([{ Image: 0, Type: 'FrontCover' }, { Image: 1 }, { Image: 2 }])
  })

  it('leaves empty fields out and rejects broken files', () => {
    expect(buildComicInfo({ Series: 'S', Summary: '' })).not.toContain('Summary')
    expect(parseComicInfo('<nope')).toBeNull()
    expect(parseComicInfo('<Other/>')).toBeNull()
  })
})

describe('release radar', () => {
  const now = new Date('2026-12-09T12:00:00Z') // A Wednesday.
  const weekly = (n: number, lastDaysAgo: number) => Array.from({ length: n }, (_, i) => new Date(now.getTime() - (lastDaysAgo + (n - 1 - i) * 7) * DAY))

  it('guesses the next weekly chapter and its weekday', () => {
    const r = radarFor(weekly(6, 2), { now })
    expect(r.state).toBe('expected')
    expect(r.intervalDays).toBe(7)
    expect(r.usualWeekday).toBe(1) // Mondays.
    expect(new Date(r.expectedAt!).toISOString().slice(0, 10)).toBe('2026-12-14')
  })

  it('says due, late and stopped as time passes', () => {
    expect(radarFor(weekly(6, 7), { now }).state).toBe('due')
    expect(radarFor(weekly(6, 10), { now }).state).toBe('late')
    expect(radarFor(weekly(6, 30), { now }).state).toBe('stopped')
  })

  it('makes no guess from too few or uneven releases, or for a finished series', () => {
    expect(radarFor(weekly(3, 2), { now }).state).toBe('unknown')
    const uneven = [1, 3, 20, 21, 50, 90].map((d) => new Date(now.getTime() - d * DAY))
    expect(radarFor(uneven, { now }).state).toBe('unknown')
    expect(radarFor(weekly(6, 2), { now, finished: true }).state).toBe('stopped')
    // A batch found at once counts as one release.
    expect(radarFor(Array.from({ length: 30 }, () => new Date(now.getTime() - DAY)), { now }).state).toBe('unknown')
  })

  it('asks quiet series less often but never waits more than three days', () => {
    const expected = radarFor(weekly(6, 2), { now })
    expect(nextCheckAt({ smart: false, radar: expected, lastFoundAt: now, now }).getTime() - now.getTime()).toBe(BASE_CHECK_MS)
    const smart = nextCheckAt({ smart: true, radar: expected, lastFoundAt: now, now }).getTime() - now.getTime()
    expect(smart).toBeGreaterThan(BASE_CHECK_MS)
    expect(smart).toBeLessThanOrEqual(MAX_CHECK_MS)
    const quiet = radarFor([], { now })
    expect(nextCheckAt({ smart: true, radar: quiet, lastFoundAt: new Date(now.getTime() - 60 * DAY), now }).getTime() - now.getTime()).toBe(MAX_CHECK_MS)
    expect(nextCheckAt({ smart: true, radar: quiet, lastFoundAt: new Date(now.getTime() - DAY), now }).getTime() - now.getTime()).toBe(BASE_CHECK_MS)
    expect(nextCheckAt({ smart: true, radar: quiet, lastFoundAt: null, failures: 2, now }).getTime() - now.getTime()).toBe(2 * BASE_CHECK_MS)
  })
})

describe('scanlator groups', () => {
  const now = new Date('2026-12-09T12:00:00Z')
  const row = (id: string, number: number | null, scanlator: string | null, status: ChapterRow['status'] = 'wanted', daysAgo = 0): ChapterRow => ({
    id,
    key: id,
    number,
    scanlator,
    status,
    foundAt: new Date(now.getTime() - daysAgo * DAY)
  })

  it('takes the preferred group and skips the others', () => {
    const out = chooseReleases([row('a', 2, 'Group A'), row('b', 2, 'Group B')], mergePrefs({ prefer: ['group b'] }, {}), now)
    expect(out.get('a')?.status).toBe('skipped')
    expect(out.has('b')).toBe(false)
  })

  it('never takes a blocked group', () => {
    const out = chooseReleases([row('a', 1, 'Bad Scans'), row('b', 2, 'Bad Scans')], mergePrefs({}, { block: ['bad scans'] }), now)
    expect(out.get('a')).toMatchObject({ status: 'skipped', reason: 'Bad Scans is blocked' })
    expect(out.get('b')?.status).toBe('skipped')
  })

  it('waits for a preferred group, then takes what there is', () => {
    const prefs = mergePrefs({ prefer: ['Group B'], patienceDays: 3 }, {})
    expect(chooseReleases([row('a', 5, 'Group A', 'wanted', 1)], prefs, now).get('a')?.status).toBe('waiting')
    expect(chooseReleases([row('a', 5, 'Group A', 'waiting', 4)], prefs, now).get('a')).toEqual({ status: 'wanted', reason: null })
  })

  it('skips other releases once one is downloaded, and leaves settled chapters alone', () => {
    const out = chooseReleases([row('a', 3, 'Group A', 'downloaded'), row('b', 3, 'Group B'), row('c', 4, 'Group A', 'ignored')], mergePrefs({ prefer: ['Group B'] }, {}), now)
    expect(out.get('b')?.status).toBe('skipped')
    expect(out.has('a')).toBe(false)
    expect(out.has('c')).toBe(false)
  })

  it('puts the series lists before the server-wide ones', () => {
    expect(mergePrefs({ prefer: ['X'] }, { prefer: ['Y', 'x'], patienceDays: 2 })).toEqual({ prefer: ['X', 'Y'], block: [], patienceDays: 2 })
  })
})

describe('pull list weeks', () => {
  it('names ISO weeks and finds their bounds', () => {
    expect(isoWeek(new Date('2026-12-09T12:00:00Z'))).toBe('2026-W50')
    expect(isoWeek(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53')
    const { start, end } = weekBounds('2026-W50')
    expect(start.toISOString()).toBe('2026-12-07T00:00:00.000Z')
    expect(end.toISOString()).toBe('2026-12-14T00:00:00.000Z')
    expect(shiftWeek('2026-W50', 1)).toBe('2026-W51')
    expect(shiftWeek('2026-W01', -1)).toBe('2025-W52')
    expect(() => weekBounds('2026-50')).toThrow()
  })
})

describe('comic packs in release decisions', () => {
  const book = { title: 'Invincible #12', authors: ['Robert Kirkman'], series: 'Invincible', position: '12' }
  const release = (title: string): Release => ({ guid: title, title, protocol: 'usenet', size: 500 * 1_048_576 })

  it('accepts a pack that covers the wanted issue', () => {
    const d = decide(release('Invincible #001-144 (2003-2018) (Digital)'), book, 'comic', DEFAULT_RULES.comic, new Set())
    expect(parseRelease('Invincible #001-144 (2003-2018)').range).toEqual({ from: 1, to: 144, volumes: false })
    expect(d.rejections).toEqual([])
    expect(d.breakdown.pack).toBe(-5)
  })

  it('rejects a pack that misses it, or any pack when packs are off', () => {
    expect(decide(release('Invincible #013-024'), book, 'comic', DEFAULT_RULES.comic, new Set()).rejections).toContain('Pack covers 13 to 24, not 12')
    expect(decide(release('Invincible #001-144'), book, 'comic', { ...DEFAULT_RULES.comic, allowPacks: false }, new Set()).rejections).toContain('Packs are turned off')
  })
})
