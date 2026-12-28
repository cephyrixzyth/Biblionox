import type { MetadataCandidate } from '@biblionox/sdk'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createFollow, refreshFollow, setAside, wantOther, type OtherListing } from '../src/acquisition/follow.js'
import { addWork } from '../src/library/catalog.js'
import { Follow, WantedItem, Work } from '../src/model/index.js'
import type { PluginHost } from '../src/plugins/host.js'
import { freshDatabase } from './helpers.js'

const c = (title: string, extra: Partial<MetadataCandidate> = {}): MetadataCandidate => ({ title, authors: ['Mira Vale'], ...extra })
const sorted = (list: MetadataCandidate[], options: Partial<Parameters<typeof setAside>[1]> = {}) => {
  const r = setAside(list, { comics: false, languages: ['en'], have: [], ...options })
  return { main: r.main.map((x) => x.title), other: Object.fromEntries(r.other.map((o) => [o.title, o.reason])) }
}

describe('sorting what a follow finds', () => {
  it('sets aside what is not a book of the author, with why', () => {
    const r = sorted([
      c('Salt and Starlight', { language: 'eng' }),
      c('Summary of Salt and Starlight'),
      c('Glass Tide Workbook'),
      c('Night Ferry', { publisher: 'SparkNotes' }),
      c('Harbor Tales Box Set'),
      c('Harbor Tales: Books 1-3'),
      c('Salt and Starlight: The Graphic Novel'),
      c('Salz und Sternenlicht', { language: 'de' }),
      c('A Collection of Tides')
    ])
    expect(r.main).toEqual(['Salt and Starlight', 'A Collection of Tides'])
    expect(r.other).toEqual({
      'Summary of Salt and Starlight': 'companion',
      'Glass Tide Workbook': 'companion',
      'Night Ferry': 'companion',
      'Harbor Tales Box Set': 'bundle',
      'Harbor Tales: Books 1-3': 'bundle',
      'Salt and Starlight: The Graphic Novel': 'adaptation',
      'Salz und Sternenlicht': 'language'
    })
  })

  it('lists a second listing of a book once, keeping different books with a shared start', () => {
    const r = sorted([c('The Glass Tide: A Novel'), c('Glass Tide'), c('Harbor Tales: The Lamp Keeper'), c('Harbor Tales: Night Ferry')])
    expect(r.main.sort()).toEqual(['Glass Tide', 'Harbor Tales: Night Ferry', 'Harbor Tales: The Lamp Keeper'])
    expect(r.other).toEqual({ 'The Glass Tide: A Novel': 'duplicate' })
  })

  it('treats comics as wanted for a comic follow and any language with no limit', () => {
    expect(sorted([c('Salt: The Graphic Novel'), c('Salz', { language: 'de' })], { comics: true, languages: [] }).other).toEqual({})
  })
})

describe('a followed author', () => {
  let sequelize: Sequelize
  let found: MetadataCandidate[] = []
  const host = { providers: async () => ['p'], invoke: async () => found } as unknown as PluginHost

  beforeAll(async () => {
    sequelize = await freshDatabase()
  })
  afterAll(async () => {
    await sequelize.close()
  })

  it('keeps the rest aside, wants one anyway, and leaves a stopped book alone', async () => {
    await addWork(sequelize, { title: 'Box Set of Tides', contributors: [{ name: 'Mira Vale', role: 'author' }], editions: [{ format: 'ebook', holdings: [{ kind: 'physical' }] }] })
    found = [c('Salt and Starlight'), c('Harbor Tales Box Set'), c('Box Set of Tides')]
    const follow = await createFollow({ kind: 'author', name: 'Mira Vale', formats: ['ebook'] })
    const id = follow.get('id') as string
    const first = await refreshFollow(sequelize, host, id, [])
    // A copy already here counts, whatever its title says.
    expect(first.ready).toHaveLength(2)
    const others = () => Follow.findByPk(id).then((f) => f!.get('others') as OtherListing[])
    expect(await others()).toMatchObject([{ title: 'Harbor Tales Box Set', reason: 'bundle' }])

    const salt = (await Work.findOne({ where: { title: 'Salt and Starlight' } }))!
    await WantedItem.update({ status: 'ignored' }, { where: { workId: salt.get('id') } })
    await refreshFollow(sequelize, host, id, [])
    expect((await WantedItem.findOne({ where: { workId: salt.get('id') } }))!.get('status')).toBe('ignored')

    const wanted = await wantOther(sequelize, id, (await others())[0].key)
    expect(wanted).toHaveLength(1)
    expect(await others()).toEqual([])
    await refreshFollow(sequelize, host, id, [])
    expect(await others()).toEqual([])
    await expect(wantOther(sequelize, id, 'nothing')).rejects.toThrow('no longer on the list')
  })
})
