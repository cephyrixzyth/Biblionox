import type { Release } from '@biblionox/sdk'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { autoSearch, failDownload } from '../src/acquisition/engine.js'
import { checkDownloads } from '../src/acquisition/monitor.js'
import { findOrCreateWork, want } from '../src/acquisition/wanted.js'
import { BlocklistEntry, ClientConnection, Download, IndexerConnection, PluginRecord, Setting, WantedItem } from '../src/model/index.js'
import type { PluginHost } from '../src/plugins/host.js'
import { freshDatabase } from './helpers.js'

let sequelize: Sequelize
let releases: Release[] = []
let refuse = new Set<string>()
let status: { state: string; progress?: number } = { state: 'downloading', progress: 0.2 }
const removed: unknown[] = []
const sent: string[] = []
const host = {
  invoke: async (_id: string, _point: string, method: string, args: unknown[]) => {
    if (method === 'search') return releases
    if (method === 'add') {
      const { release } = args[1] as { release: Release }
      if (refuse.has(release.guid)) throw new Error('Client said no')
      sent.push(release.guid)
      return { ref: release.guid }
    }
    if (method === 'status') return (args[1] as string[]).map((ref) => ({ ref, ...status }))
    if (method === 'remove') removed.push(args.slice(1))
    return {}
  }
} as unknown as PluginHost

const release = (guid: string, seeders: number): Release => ({ guid, title: 'Mira Vale - Salt and Starlight [EPUB]', protocol: 'torrent', magnet: 'magnet:?x', size: 2e6, seeders })

beforeAll(async () => {
  sequelize = await freshDatabase()
  for (const [id, point] of [
    ['test.indexer', 'indexer'],
    ['test.client', 'download-client']
  ])
    await PluginRecord.create({ id,  version: '1', origin: 'builtin', enabled: true, grantedPermissions: [], manifest: { id, name: id, version: '1', provides: [point], protocols: ['torrent'] } })
  await IndexerConnection.create({ name: 'ix', pluginId: 'test.indexer', kinds: ['ebook'] })
  await ClientConnection.create({ name: 'dl', pluginId: 'test.client' })
})
afterAll(async () => {
  await sequelize.close()
})

let wantedId = ''
beforeEach(async () => {
  await Download.destroy({ where: {} })
  await BlocklistEntry.destroy({ where: {} })
  await WantedItem.destroy({ where: {} })
  await Setting.destroy({ where: {} })
  refuse = new Set()
  sent.length = removed.length = 0
  status = { state: 'downloading', progress: 0.2 }
  releases = [release('a', 30), release('b', 10), release('c', 5), release('d', 4), release('e', 3)]
  const { work } = await findOrCreateWork(sequelize, { title: 'Salt and Starlight', authors: ['Mira Vale'] })
  wantedId = (await want({ workId: work.get('id') as string, format: 'ebook' })).get('id') as string
})

const row = async () => (await WantedItem.findByPk(wantedId))!
const fail = async () => failDownload((await Download.findOne({ where: { status: 'sent' } }))!, 'Broken')
const minutesAway = async () => Math.round((new Date((await row()).get('nextSearchAt') as Date).getTime() - Date.now()) / 60_000)

describe('trying again', () => {
  it('hands over the next best release when the client refuses one', async () => {
    refuse = new Set(['a'])
    expect((await autoSearch(host, wantedId)).grabbed).toBeTruthy()
    expect(sent).toEqual(['b'])
  })

  it('waits when the client refuses them all, and a person can still search now', async () => {
    refuse = new Set(releases.map((r) => r.guid))
    await autoSearch(host, wantedId)
    await autoSearch(host, wantedId)
    expect(await minutesAway()).toBe(30)
    expect((await autoSearch(host, wantedId)).reason).toBe('Waiting before trying again')
    refuse = new Set()
    expect((await autoSearch(host, wantedId, { manual: true })).grabbed).toBeTruthy()
  })

  it('takes the next release at once after one failure, then waits longer each time', async () => {
    await autoSearch(host, wantedId)
    await fail()
    expect((await row()).get('nextSearchAt')).toBeNull()
    await autoSearch(host, wantedId)
    expect(sent).toEqual(['a', 'b'])
    await fail()
    expect(await minutesAway()).toBe(30)
  })

  it('stops after the limit for the week, whatever is restarted in between', async () => {
    for (let i = 0; i < 3; i++) {
      await WantedItem.update({ nextSearchAt: null }, { where: { id: wantedId } })
      await autoSearch(host, wantedId)
      await fail()
    }
    await WantedItem.update({ nextSearchAt: null }, { where: { id: wantedId } })
    expect((await autoSearch(host, wantedId)).reason).toBe('Tried 3 times this week')
    expect(sent).toHaveLength(3)
    expect(await minutesAway()).toBeGreaterThan(6 * 24 * 60)
    await Setting.create({ key: 'acquisition.triesPerWeek', value: '0' })
    await WantedItem.update({ nextSearchAt: null }, { where: { id: wantedId } })
    expect((await autoSearch(host, wantedId)).grabbed).toBeTruthy()
  })
})

describe('a stuck download', () => {
  const hours = (n: number) => new Date(Date.now() - n * 3_600_000)
  const age = async (progressAt: Date, seenAt = new Date()) => Download.update({ progressAt, seenAt, progress: 0.2 }, { where: { wantedId } })

  it('fails after hours without progress, leaves the client and is not picked again', async () => {
    await autoSearch(host, wantedId)
    await checkDownloads(host)
    await age(hours(7))
    const r = await checkDownloads(host)
    expect(r.research).toEqual([wantedId])
    expect((await Download.findOne({ where: { wantedId } }))!.get('error')).toBe('No progress for 6 hours')
    expect(removed).toEqual([['a', true]])
    expect(await BlocklistEntry.count({ where: { guid: 'a' } })).toBe(1)
  })

  it('does not count progress, waiting in the queue, being paused, or time it was not watched', async () => {
    await autoSearch(host, wantedId)
    for (const [next, seen] of [
      [{ state: 'downloading', progress: 0.3 }, new Date()],
      [{ state: 'queued', progress: 0.2 }, new Date()],
      [{ state: 'paused', progress: 0.2 }, new Date()],
      // The server was off: nothing is known about those hours.
      [{ state: 'downloading', progress: 0.2 }, hours(8)]
    ] as const) {
      status = next
      await age(hours(7), seen)
      expect((await checkDownloads(host)).research).toEqual([])
    }
    await Setting.create({ key: 'acquisition.stallHours', value: '0' })
    await age(hours(100))
    expect((await checkDownloads(host)).research).toEqual([])
  })
})
