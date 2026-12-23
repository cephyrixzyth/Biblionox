import { describe, expect, it } from 'vitest'
import { toIcs } from '../src/acquisition/calendar.js'
import { mapPath } from '../src/acquisition/connections.js'
import { fullDate } from '../src/acquisition/follow.js'
import { expectedRuntime, pickFiles } from '../src/acquisition/import.js'
import { decide, DEFAULT_RULES, matchScore, parseRelease, rank, waitMinutes } from '../src/acquisition/release.js'
import { magnetHash } from '../src/plugins/builtin/client-util.js'
import { folderName } from '../src/plugins/builtin/real-debrid.js'
import { toStatus as delugeStatus } from '../src/plugins/builtin/deluge.js'
import { fromHistory as nzbgetHistory } from '../src/plugins/builtin/nzbget.js'
import { toStatus as qbitStatus } from '../src/plugins/builtin/qbittorrent.js'
import { fromHistory as sabHistory, fromQueue as sabQueue } from '../src/plugins/builtin/sabnzbd.js'
import { folderStatus, toReleases } from '../src/plugins/builtin/slskd.js'
import { toStatus as transmissionStatus } from '../src/plugins/builtin/transmission.js'
import { parseFeed } from '../src/plugins/builtin/znab.js'
import { XMLParser } from 'fast-xml-parser'

const book = { title: 'Salt and Starlight', authors: ['Mira Vale'] }

describe('release names', () => {
  it('reads file types, kind, year, language, bitrate and flags', () => {
    const r = parseRelease('Mira.Vale-Salt.and.Starlight.2026.RETAIL.EPUB-GRP')
    expect(r).toMatchObject({ fileTypes: ['epub'], kind: 'ebook', year: 2026, retail: true })
    expect(r.cleanTitle).toContain('Salt and Starlight')
    const a = parseRelease('Mira Vale - Salt and Starlight (Unabridged) [M4B] 64kbps German')
    expect(a).toMatchObject({ kind: 'audiobook', abridged: false, bitrateKbps: 64, language: 'de' })
    expect(parseRelease('Harbor Tales v03 (2024) (Digital) [CBZ]')).toMatchObject({ kind: 'comic', volume: 3 })
    expect(parseRelease('Some Book [EPUB+MOBI]').kind).toBe('ebook')
    expect(parseRelease('Some Book [EPUB] [M4B]').kind).toBeNull()
  })

  it('matches names to books', () => {
    expect(matchScore('Mira Vale - Salt and Starlight (2026) [EPUB]', book)).toBeGreaterThan(0.9)
    expect(matchScore('Salt.and.Starlight.EPUB', book)).toBeGreaterThanOrEqual(0.6)
    expect(matchScore('Mira Vale - Glass Tide [EPUB]', book)).toBeLessThan(0.6)
    expect(matchScore('Salt [EPUB]', { title: 'Salt', authors: ['Mira Vale'] })).toBeGreaterThan(0.6)
    expect(matchScore('Pepper [EPUB]', { title: 'Salt', authors: ['Mira Vale'] })).toBe(0)
    expect(matchScore('Café Society by Zoë Ånder', { title: 'Cafe Society', authors: ['Zoe Ander'] })).toBe(1)
  })

  it('scores by format, fit and seeders, and says why a release is passed over', () => {
    const rules = DEFAULT_RULES.ebook
    const epub = decide({ guid: 'a', title: 'Mira Vale - Salt and Starlight [EPUB] Retail', protocol: 'torrent', size: 2e6, seeders: 4 }, book, 'ebook', rules, new Set())
    const mobi = decide({ guid: 'b', title: 'Mira Vale - Salt and Starlight [MOBI]', protocol: 'torrent', size: 2e6, seeders: 400 }, book, 'ebook', rules, new Set())
    const audio = decide({ guid: 'c', title: 'Mira Vale - Salt and Starlight [M4B]', protocol: 'torrent', size: 2e8, seeders: 9 }, book, 'ebook', rules, new Set())
    const blocked = decide({ guid: 'd', title: 'Mira Vale - Salt and Starlight [EPUB]', protocol: 'torrent', seeders: 9 }, book, 'ebook', rules, new Set(['d']))
    const dead = decide({ guid: 'e', title: 'Mira Vale - Salt and Starlight [EPUB]', protocol: 'torrent', seeders: 0 }, book, 'ebook', rules, new Set())
    const usenet = decide({ guid: 'f', title: 'Mira Vale - Salt and Starlight [EPUB]', protocol: 'usenet', size: 3e6 }, book, 'ebook', rules, new Set())
    expect(epub.rejections).toEqual([])
    expect(epub.breakdown).toMatchObject({ format: 100, retail: 10 })
    expect(mobi.score).toBeLessThan(epub.score)
    expect(audio.rejections).toContain('Looks like an audiobook')
    expect(blocked.rejections).toContain('On the blocklist')
    expect(dead.rejections).toContain('Fewer than 1 seeders')
    expect(usenet.rejections).toEqual([])
    const ranked = rank([audio, mobi, dead, epub]).map((d) => d.release.guid)
    expect(ranked.slice(0, 2)).toEqual(['a', 'b'])
    expect(ranked.slice(2).sort()).toEqual(['c', 'e'])
    const strict = decide(
      { guid: 'g', title: 'Mira Vale - Salt and Starlight (Abridged) [MP3] 16kbps', protocol: 'torrent', size: 50e6, seeders: 3 },
      book,
      'audiobook',
      { ...DEFAULT_RULES.audiobook, forbidden: ['abridged edition'], required: ['mp3'], preferred: [{ term: 'mp3', score: 7 }] },
      new Set()
    )
    expect(strict.rejections).toEqual(expect.arrayContaining(['Abridged', 'Bitrate below 32 kbps']))
    expect(strict.breakdown['"mp3"']).toBe(7)
  })

  it('uses Soulseek file lists when the name has no file type', () => {
    const d = decide({ guid: 's', title: 'Mira Vale - Salt and Starlight', protocol: 'soulseek', files: [{ name: '01.flac' }, { name: '02.flac' }] }, book, 'audiobook', DEFAULT_RULES.audiobook, new Set())
    expect(d.rejections).toEqual([])
    expect(d.breakdown.format).toBe(100 - 3 * 15)
  })
})

describe('custom formats, delays and runtimes', () => {
  const base = { protocol: 'torrent' as const, seeders: 10, size: 300 * 1_048_576 }
  const rules = {
    ...DEFAULT_RULES.audiobook,
    customFormats: [
      { name: 'Graphic Audio', pattern: 'graphic\\s*audio', score: -30 },
      { name: 'Sample', pattern: '\\bsample\\b', score: 0, reject: true }
    ]
  }
  it('scores and rejects by custom format', () => {
    const plain = decide({ ...base, guid: 'a', title: 'Mira Vale - Salt and Starlight (Unabridged) [M4B]' }, book, 'audiobook', rules, new Set())
    const dramatised = decide({ ...base, guid: 'b', title: 'Mira Vale - Salt and Starlight [GraphicAudio] [M4B]' }, book, 'audiobook', rules, new Set())
    const sample = decide({ ...base, guid: 'c', title: 'Mira Vale - Salt and Starlight SAMPLE [M4B]' }, book, 'audiobook', rules, new Set())
    expect(dramatised.breakdown['Graphic Audio']).toBe(-30)
    expect(plain.breakdown['Graphic Audio']).toBeUndefined()
    expect(sample.rejections).toContain('Matches "Sample"')
    expect(rank([dramatised, plain, sample]).map((d) => d.release.guid)).toEqual(['a', 'b', 'c'])
  })

  it('waits out the delay for the protocol unless the score is high enough', () => {
    const now = Date.parse('2026-12-17T12:00:00Z')
    const delayed = { ...rules, delay: { torrent: 120, usenet: 0, bypassScore: 200 } }
    const release = { ...base, guid: 'd', title: 'x', publishedAt: '2026-12-17T11:30:00Z' }
    expect(waitMinutes({ release, score: 150 }, delayed, now)).toBe(90)
    expect(waitMinutes({ release, score: 200 }, delayed, now)).toBe(0)
    expect(waitMinutes({ release: { ...release, protocol: 'usenet' }, score: 150 }, delayed, now)).toBe(0)
    expect(waitMinutes({ release: { ...release, publishedAt: '2026-12-17T09:00:00Z' }, score: 150 }, delayed, now)).toBe(0)
    expect(waitMinutes({ release: { ...release, publishedAt: undefined }, score: 150 }, delayed, now)).toBe(0)
    expect(waitMinutes({ release, score: 150 }, rules, now)).toBe(0)
  })

  it('finds the expected runtime from the audiobook edition, else the Audible catalogue', async () => {
    const edition = (format: string, durationSec: number | null, externalIds = {}) => ({ get: (k: string) => ({ format, durationSec, externalIds })[k] })
    const work = (editions: unknown[], externalIds = {}) => ({ get: (k: string) => ({ editions, externalIds })[k] }) as never
    const asked: unknown[] = []
    const host = {
      providers: async () => ['builtin.audible-catalog'],
      invoke: async (_id: string, _point: string, _method: string, args: unknown[]) => {
        asked.push(args[0])
        return [
          { title: 'Salt and Starlight (Dramatised)', durationSec: 9000, confidence: 0.95, asin: 'B0OTHER' },
          { title: 'Salt and Starlight', durationSec: 36000, confidence: 0.85, asin: 'B0SALT' }
        ]
      }
    } as never
    expect(await expectedRuntime(host, work([edition('audiobook', 3600)]), book)).toEqual({ sec: 3600, from: 'the audiobook edition' })
    expect(await expectedRuntime(host, work([edition('ebook', null)], { asin: 'B0SALT' }), book)).toEqual({ sec: 36000, from: 'Audible' })
    expect(asked[0]).toMatchObject({ asin: 'B0SALT', title: 'Salt and Starlight', author: 'Mira Vale', kind: 'audiobook' })
    expect(await expectedRuntime(host, work([edition('ebook', null)]), book)).toEqual({ sec: 9000, from: 'Audible' })
    expect(await expectedRuntime(undefined, work([edition('ebook', null)]), book)).toBeNull()
  })
})

describe('helpers', () => {
  it('maps client paths onto local ones', () => {
    expect(mapPath('/downloads/books/Salt', '/downloads', '/mnt/dl')).toBe('/mnt/dl/books/Salt')
    expect(mapPath('D:\\Torrents\\Salt', 'D:\\Torrents', '/srv/torrents')).toBe('/srv/torrents/Salt')
    expect(mapPath('/other/Salt', '/downloads', '/mnt/dl')).toBe('/other/Salt')
    expect(mapPath('/downloadsX/Salt', '/downloads', '/mnt/dl')).toBe('/downloadsX/Salt')
  })

  it('reads magnet hashes, including base32 ones', () => {
    expect(magnetHash('magnet:?xt=urn:btih:ABCDEF0123456789ABCDEF0123456789ABCDEF01&dn=x')).toBe('abcdef0123456789abcdef0123456789abcdef01')
    expect(magnetHash('magnet:?xt=urn:btih:VPG4AAAAAAAAAAAAAAAAAAAAAAAAAAAA')).toBe('abcdc00000000000000000000000000000000000')
    expect(magnetHash('https://example.com')).toBeUndefined()
  })

  it("never lets a torrent's name point a download outside its folder", () => {
    expect(folderName('..')).toBe('download')
    expect(folderName('../../etc')).toBe('etc')
    expect(folderName('.hidden')).toBe('hidden')
    expect(folderName('Salt: A World History')).toBe('Salt A World History')
  })

  it('fills in partial dates', () => {
    expect(fullDate('2026')).toBe('2026-01-01')
    expect(fullDate('2026-03')).toBe('2026-03-01')
    expect(fullDate('2026-03-14T00:00:00Z')).toBe('2026-03-14')
    expect(fullDate('soon')).toBeNull()
  })

  it('picks the best file, or every track of the best audio type', () => {
    expect(pickFiles(['/d/a.mobi', '/d/a.epub', '/d/cover.jpg'], 'ebook', ['epub', 'mobi'])).toEqual(['/d/a.epub'])
    expect(pickFiles(['/d/01.mp3', '/d/02.mp3', '/d/sample.mp3', '/d/x.epub'], 'audiobook', ['m4b', 'mp3'])).toEqual(['/d/01.mp3', '/d/02.mp3'])
    expect(pickFiles(['/d/a.txt'], 'ebook', ['epub'])).toEqual([])
  })

  it('writes a valid iCalendar feed with folded lines', () => {
    const ics = toIcs(
      [{ id: 'w1', workId: 'x', format: 'ebook', status: 'upcoming', releaseDate: '2099-05-01', title: 'A Very Long Title, With Commas; and Semicolons That Goes On And On For A While', authors: ['Mira Vale'], series: null, position: null } as never],
      'Biblionox',
      new Date('2026-01-01T00:00:00Z')
    )
    expect(ics).toContain('DTSTART;VALUE=DATE:20990501')
    expect(ics).toContain('DTEND;VALUE=DATE:20990502')
    expect(ics).toContain('\\, With Commas\\; and')
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75)
  })
})

describe('indexer and client plugins', () => {
  it('parses Torznab and Newznab feeds', () => {
    const xml = `<?xml version="1.0"?><rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
      <item><title>Mira Vale - Salt and Starlight [EPUB]</title><guid>https://ix.example/t/1</guid><link>https://ix.example/dl/1.torrent</link>
        <comments>https://ix.example/t/1</comments><pubDate>Tue, 10 Feb 2026 10:00:00 +0000</pubDate><size>2097152</size>
        <enclosure url="https://ix.example/dl/1.torrent" length="2097152" type="application/x-bittorrent"/>
        <torznab:attr name="seeders" value="12"/><torznab:attr name="peers" value="15"/><torznab:attr name="infohash" value="ABCDEF0123456789ABCDEF0123456789ABCDEF01"/><torznab:attr name="category" value="7020"/></item>
      <item><title>Only a magnet</title><guid>m2</guid><link>magnet:?xt=urn:btih:1111111111111111111111111111111111111111</link></item>
    </channel></rss>`
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', isArray: (n) => ['item', 'category'].includes(n) || n.endsWith(':attr') })
    const [a, b] = parseFeed(parser.parse(xml), 'torrent')
    expect(a).toMatchObject({ guid: 'https://ix.example/t/1', seeders: 12, leechers: 3, size: 2097152, infoHash: 'abcdef0123456789abcdef0123456789abcdef01', categories: [7020], downloadUrl: 'https://ix.example/dl/1.torrent' })
    expect(a.publishedAt).toBe('2026-02-10T10:00:00.000Z')
    expect(b).toMatchObject({ magnet: 'magnet:?xt=urn:btih:1111111111111111111111111111111111111111', downloadUrl: undefined })
  })

  it('maps each client state onto download states', () => {
    expect(qbitStatus({ hash: 'h', state: 'stalledUP', progress: 1, content_path: '/dl/Salt' })).toMatchObject({ state: 'completed', seeding: true, outputPath: '/dl/Salt' })
    expect(qbitStatus({ hash: 'h', state: 'pausedDL', progress: 0.2 }).state).toBe('paused')
    expect(qbitStatus({ hash: 'h', state: 'missingFiles', progress: 0.2 }).state).toBe('failed')
    expect(transmissionStatus({ hashString: 'h', status: 6, percentDone: 1, leftUntilDone: 0, downloadDir: '/dl/', name: 'Salt', error: 0, errorString: '' })).toMatchObject({ state: 'completed', seeding: true, outputPath: '/dl/Salt' })
    expect(transmissionStatus({ hashString: 'h', status: 4, percentDone: 0.5, leftUntilDone: 9, downloadDir: '/dl', name: 'Salt', error: 3, errorString: 'No space' })).toMatchObject({ state: 'failed', message: 'No space' })
    expect(delugeStatus('h', { state: 'Seeding', progress: 100, save_path: '/dl', name: 'Salt', is_finished: true })).toMatchObject({ state: 'completed', seeding: true, progress: 1 })
    expect(sabQueue({ nzo_id: 'n', status: 'Downloading', percentage: '40' })).toMatchObject({ state: 'downloading', progress: 0.4 })
    expect(sabHistory({ nzo_id: 'n', status: 'Completed', storage: '/dl/Salt' })).toMatchObject({ state: 'completed', outputPath: '/dl/Salt' })
    expect(sabHistory({ nzo_id: 'n', status: 'Failed', storage: '', fail_message: 'CRC error' })).toMatchObject({ state: 'failed', message: 'CRC error' })
    expect(sabHistory({ nzo_id: 'n', status: 'Extracting', storage: '' }).state).toBe('downloading')
    expect(nzbgetHistory({ NZBID: 3, Status: 'SUCCESS/UNPACK', DestDir: '/dl/a', FinalDir: '/dl/b' })).toMatchObject({ state: 'completed', outputPath: '/dl/b' })
    expect(nzbgetHistory({ NZBID: 3, Status: 'FAILURE/PAR', DestDir: '/dl/a' }).state).toBe('failed')
  })

  it('turns Soulseek answers into one release per folder', () => {
    const releases = toReleases([
      {
        username: 'reader1',
        files: [
          { filename: '@@abc\\Books\\Mira Vale\\Salt and Starlight\\01.mp3', size: 100 },
          { filename: '@@abc\\Books\\Mira Vale\\Salt and Starlight\\02.mp3', size: 100 },
          { filename: '@@abc\\Books\\Mira Vale\\Salt and Starlight\\cover.jpg', size: 5 },
          { filename: '@@abc\\Books\\Mira Vale\\Glass Tide.epub', size: 7 }
        ]
      }
    ])
    expect(releases.map((r) => r.title)).toEqual(['Mira Vale - Salt and Starlight', 'Books - Mira Vale'])
    expect(releases[0]).toMatchObject({ protocol: 'soulseek', size: 200, guid: 'slsk:reader1:@@abc\\Books\\Mira Vale\\Salt and Starlight' })
    const ref = JSON.stringify({ username: 'reader1', directory: '@@abc\\Books\\Mira Vale\\Salt and Starlight' })
    const done = folderStatus(ref, [{ id: '1', filename: 'x', state: 'Completed, Succeeded', percentComplete: 100 }], '/downloads')
    expect(done).toMatchObject({ state: 'completed', outputPath: '/downloads/Salt and Starlight' })
    expect(folderStatus(ref, [{ id: '1', filename: 'x\\01.mp3', state: 'Completed, Errored', percentComplete: 10 }], '/downloads').state).toBe('failed')
    expect(folderStatus(ref, [], '/downloads').state).toBe('missing')
  })
})
