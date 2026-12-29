import type { Release, SearchQuery } from '@biblionox/sdk'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { autoSearch, searchWanted } from '../src/acquisition/engine.js'
import { feedSync } from '../src/acquisition/feed.js'
import { createFollow, followEdition, refreshFollow, type OtherListing } from '../src/acquisition/follow.js'
import { importDownload } from '../src/acquisition/import.js'
import { fitsIssue, readIssue } from '../src/acquisition/issues.js'
import { createApp } from '../src/app.js'
import { scanLibrary } from '../src/library/scan.js'
import { ClientConnection, Download, Follow, IndexerConnection, Library, PluginRecord, WantedItem } from '../src/model/index.js'
import { PeriodicalIssue } from '../src/model/periodicals.js'
import type { PluginHost } from '../src/plugins/host.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

describe('reading an issue from a release name', () => {
  const date = (name: string) => {
    const r = readIssue(name, 'Moon Review')
    return r && 'date' in r ? [r.date, r.byDay, r.label] : r
  }
  it('reads days, months, spans and seasons', () => {
    expect(date('Moon.Review.March.2026.True.PDF-GRP')).toEqual(['2026-03-01', false, null])
    expect(date('Moon Review - 14 March 2026')).toEqual(['2026-03-14', true, null])
    expect(date('Moon Review 2026-03-14.pdf')).toEqual(['2026-03-14', true, null])
    expect(date('Moon_Review_14.03.2026')).toEqual(['2026-03-14', true, null])
    expect(date('Moon Review 03-14-2026')).toEqual(['2026-03-14', true, null])
    expect(date('Moon Review March 14th, 2026')).toEqual(['2026-03-14', true, null])
    expect(date('Moon Review - 14-20 March 2026')).toEqual(['2026-03-14', true, null])
    expect(date('Moon Review 28 February - 6 March 2026')).toEqual(['2026-02-28', true, null])
    expect(date('Moon Review December 2026 - January 2027')).toEqual(['2026-12-01', false, null])
    expect(date('Moon Review December/January 2027')).toEqual(['2026-12-01', false, null])
    expect(date('The Moon Review Magazine - Autumn 2026')).toEqual(['2026-09-01', false, null])
    expect(date('[Magazine] Moon Review 2026-03 [PDF]')).toEqual(['2026-03-01', false, null])
    expect(date('Moon Review März 2026 German')).toEqual(['2026-03-01', false, null])
    expect(date('Moon Review No. 245 March 2026')).toEqual(['2026-03-01', false, '245'])
    expect(date('Moon Review #245 (2026)')).toEqual([null, false, '245'])
  })
  it('leaves out packs, specials, other magazines and dates that are not real', () => {
    for (const name of ['Moon Review January-December 2025', 'Moon Review 2025 Full Year', 'Moon Review 2025', 'Moon Review Special March 2026', 'Half Moon Review March 2026', 'Moon Reviews March 2026', 'Moon Review 2026-02-31']) expect(date(name), name).toBeNull()
    expect(date('Moon Review UK - March 2026')).toEqual({ other: 'Moon Review UK' })
    expect(date('Moon.Review.Kids.Issue.12')).toEqual({ other: 'Moon Review Kids' })
  })
  it('tells the issues of a weekly apart by day', () => {
    const issue = { publication: 'Moon Review', date: '2026-03-14', label: null }
    expect(fitsIssue('Moon Review March 2026', issue)).toBe(true)
    expect(fitsIssue('Moon Review March 2026', { ...issue, weekly: true })).toBe(false)
    expect(fitsIssue('Moon Review 16 March 2026', { ...issue, weekly: true })).toBe(true)
    expect(fitsIssue('Moon Review 21 March 2026', { ...issue, weekly: true })).toBe(false)
  })
})

describe('a followed magazine', () => {
  let sequelize: Sequelize
  let library: Library
  const root = tempDir('magazines')
  const downloads = tempDir('magazine-downloads')
  let releases: string[] = []
  let queries: SearchQuery[] = []
  let sent: string[] = []
  const toRelease = (title: string): Release => ({ guid: title, title, protocol: 'usenet', size: 40_000_000, publishedAt: '2026-03-02T00:00:00Z' })
  const host = {
    providers: async () => [],
    invoke: async (_id: string, _point: string, method: string, args: unknown[]) => {
      if (method === 'search') {
        const q = args[1] as SearchQuery
        queries.push(q)
        const words = q.term.toLowerCase().split(' ')
        return releases.filter((r) => words.every((w) => r.toLowerCase().includes(w))).map(toRelease)
      }
      if (method === 'recent') return releases.map(toRelease)
      if (method === 'add') {
        sent.push((args[1] as { release: Release }).release.title)
        return { ref: `ref-${sent.length}` }
      }
      return []
    }
  } as unknown as PluginHost

  beforeAll(async () => {
    sequelize = await freshDatabase()
    await PluginRecord.create({ id: 'ix', enabled: true, origin: 'builtin', version: '1', grantedPermissions: [], manifest: { id: 'ix', name: 'Ix', version: '1', provides: ['indexer'], protocols: ['usenet'] } })
    await PluginRecord.create({ id: 'dl', enabled: true, origin: 'builtin', version: '1', grantedPermissions: [], manifest: { id: 'dl', name: 'Dl', version: '1', provides: ['download-client'], protocols: ['usenet'] } })
    await IndexerConnection.create({ name: 'Ix', pluginId: 'ix', settings: {}, kinds: ['ebook'], enabled: true, rss: true, priority: 1 })
    await ClientConnection.create({ name: 'Dl', pluginId: 'dl', settings: {}, enabled: true, priority: 1 })
  })
  afterAll(() => sequelize.close())

  it('needs somewhere to file issues', async () => {
    await Library.create({ name: 'Books', type: 'books', folders: [tempDir('books')] })
    await expect(createFollow({ kind: 'magazine', name: 'Moon Review' })).rejects.toThrow('periodicals library')
    library = await Library.create({ name: 'Magazines', type: 'periodicals', folders: [root] })
  })

  it('wants each new issue once, from the day it is followed', async () => {
    releases = ['Moon.Review.March.2026.PDF-GRP', 'Moon Review - March 2026 (True PDF)', 'Moon Review April 2026 PDF', 'Moon Review January 2026 PDF', 'Moon Review UK March 2026 PDF', 'Moon Review March 2099 PDF']
    const follow = await createFollow({ kind: 'magazine', name: 'Moon Review', since: '2026-02-10' })
    const id = follow.get('id') as string
    expect(follow.get('libraryId')).toBe(library.get('id'))
    const first = await refreshFollow(sequelize, host, id, [])
    expect([first.added, first.ready.length]).toEqual([2, 2])
    expect(queries[0]).toMatchObject({ term: 'Moon Review', kind: 'ebook', magazine: true })
    expect((await PeriodicalIssue.findAll({ order: [['issueDate', 'ASC']] })).map((i) => i.get('issueDate'))).toEqual(['2026-03-01', '2026-04-01'])
    expect((await refreshFollow(sequelize, host, id, [])).added).toBe(0)
    await follow.reload()
    expect(follow.get('others')).toMatchObject([{ title: 'Moon Review UK', reason: 'edition' }])

    const uk = await followEdition(follow, (follow.get('others') as OtherListing[])[0].key, (await userWithToken('editor')).id)
    expect([uk.get('name'), uk.get('since')]).toEqual(['Moon Review UK', '2026-02-10'])
    await refreshFollow(sequelize, host, id, [])
    expect((await follow.reload()).get('others')).toEqual([])
  })

  it('grabs only that issue, and files it where a scan reads it back', async () => {
    const march = (await PeriodicalIssue.findOne({ where: { issueDate: '2026-03-01' } }))!
    const wanted = (await WantedItem.findOne({ where: { workId: march.get('workId') } }))!
    queries = []
    const { decisions } = await searchWanted(host, wanted.get('id') as string)
    expect(queries[0].term).toBe('Moon Review 2026')
    const rejected = Object.fromEntries(decisions.map((d) => [d.release.title, d.rejections]))
    expect(rejected['Moon.Review.March.2026.PDF-GRP']).toEqual([])
    expect(rejected['Moon Review April 2026 PDF']).toContain('Not this issue of the magazine')
    expect(rejected['Moon Review UK March 2026 PDF']).toContain('Not this issue of the magazine')

    const { grabbed } = await autoSearch(host, wanted.get('id') as string)
    expect(sent[0]).toContain('March')
    const out = path.join(downloads, 'march')
    mkdirSync(out)
    writeFileSync(path.join(out, 'mr0326-hires.pdf'), '%PDF-1.7')
    await Download.update({ status: 'completed', outputPath: out }, { where: { id: grabbed } })
    expect(await importDownload(sequelize, undefined, grabbed!)).toMatchObject({ imported: true })
    expect(existsSync(path.join(root, 'Moon Review', '2026-03-01.pdf'))).toBe(true)
    expect((await wanted.reload()).get('status')).toBe('imported')
    expect(await scanLibrary(sequelize, library.get('id') as string)).toMatchObject({ added: 0, known: 1, problems: [] })

    const app = createApp(sequelize, {})
    const who = await userWithToken('reader', 'user')
    const list = await request(app).get(`/api/v2/periodicals/${library.get('id')}`).set(who.auth).expect(200)
    // The April issue is wanted but not here, so it is not listed.
    expect(list.body.issues).toMatchObject([{ publication: 'Moon Review', issueDate: '2026-03-01' }])
    const waiting = await request(app).get('/api/v2/acquisition/wanted?status=wanted').set(who.auth).expect(200)
    expect(waiting.body.wanted).toMatchObject([{ title: 'Moon Review — 2026-04', magazine: true }])
  })

  it('takes the next issue from an indexer’s feed, and never a file for another', async () => {
    sent = []
    releases = ['Moon Review May 2026 PDF', 'Moon Review UK April 2026 PDF']
    await feedSync(host)
    expect(sent).toEqual([])
    releases.push('Moon.Review.April.2026.PDF-GRP')
    await feedSync(host)
    expect(sent).toEqual(['Moon.Review.April.2026.PDF-GRP'])
  })

  it('goes by number when no release has a date, and keeps a name no folder can have', async () => {
    releases = ['Sea/Sky Issue 41 PDF', 'Sea/Sky Issue 42 PDF', 'Sea/Sky Issue 42 HQ PDF']
    const follow = await createFollow({ kind: 'magazine', name: 'Sea/Sky', weekly: true })
    const r = await refreshFollow(sequelize, host, follow.get('id') as string, [])
    expect(r.added).toBe(2)
    expect((await refreshFollow(sequelize, host, follow.get('id') as string, [])).added).toBe(0)
    const issue = (await PeriodicalIssue.findOne({ where: { issueLabel: '42' } }))!
    const wanted = (await WantedItem.findOne({ where: { workId: issue.get('workId') } }))!
    const { grabbed } = await autoSearch(host, wanted.get('id') as string)
    const out = path.join(downloads, 'sea.pdf')
    writeFileSync(out, '%PDF-1.7')
    await Download.update({ status: 'completed', outputPath: out }, { where: { id: grabbed } })
    expect(await importDownload(sequelize, undefined, grabbed!)).toMatchObject({ imported: true })
    const report = (await Download.findByPk(grabbed!))!.get('report') as { files: string[] }
    expect(path.basename(report.files[0])).toBe('2026-03-02 Issue 42.pdf')
    expect(JSON.parse(readFileSync(report.files[0].replace('.pdf', '.issue.json'), 'utf8'))).toEqual({ publication: 'Sea/Sky' })
    expect(await Follow.count({ where: { kind: 'magazine' } })).toBe(3)
  })
})
