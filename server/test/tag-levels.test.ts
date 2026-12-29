import { afterAll, beforeAll, expect, it } from 'vitest'
import { canSeeWork, type Access } from '../src/auth/access.js'
import { addWork } from '../src/library/catalog.js'
import { libraryFacets } from '../src/library/facets.js'
import { addWorkTags, tagsAbove } from '../src/library/tags.js'
import { workWhere } from '../src/library/work-filters.js'
import { Work } from '../src/model/index.js'
import { freshDatabase } from './helpers.js'

const sequelize = await freshDatabase()
afterAll(() => sequelize.close())
const all: Access = { unrestricted: true, libraryIds: null, maxAge: null, includeUnrated: true, hiddenTags: [], canDownload: true } as never
const ids: Record<string, string> = {}
beforeAll(async () => {
  for (const [title, tags] of Object.entries({
    Forum: ['history/rome', 'history'],
    Legion: ['History / Rome / Army'],
    Prehistory: ['prehistory', 'history_x'],
    Clock: ['24/7'],
    Percent: ['100%/off']
  })) {
    const w = await addWork(sequelize, { title })
    ids[title] = w.get('id') as string
    await addWorkTags(ids[title], tags)
  }
})
const found = async (tags: string[]) => (await Work.findAll({ where: workWhere({ tags } as never, 'nobody', all) })).map((w) => w.get('title')).sort()

it('names the levels above a tag', () => {
  expect(tagsAbove('history / rome / army')).toEqual(['history', 'history/rome'])
  expect(tagsAbove('history')).toEqual([])
  expect(tagsAbove('24/7')).toEqual([])
})

it('finds the books of the levels below a tag too', async () => {
  expect(await found(['history'])).toEqual(['Forum', 'Legion'])
  expect(await found(['history/rome'])).toEqual(['Forum', 'Legion'])
  expect(await found(['history/rome/army'])).toEqual(['Legion'])
  expect(await found(['history_x'])).toEqual(['Prehistory'])
  expect(await found(['1'])).toEqual([])
})

it('lists the levels above as choices, each book counted once', async () => {
  const { tags } = await libraryFacets(all)
  const count = (v: string) => tags.find((t) => t.value === v)?.books
  expect(count('history')).toBe(2)
  expect(count('history/rome')).toBe(2)
  expect(count('history/rome/army')).toBe(1)
  expect(count('24')).toBeUndefined()
  expect(count('24/7')).toBe(1)
})

it('hides the levels below a hidden tag', async () => {
  const child = { ...all, unrestricted: false, hiddenTags: ['history'] } as Access
  expect(await canSeeWork(child, ids.Legion)).toBe(false)
  expect(await canSeeWork(child, ids.Forum)).toBe(false)
  expect(await canSeeWork(child, ids.Prehistory)).toBe(true)
})
