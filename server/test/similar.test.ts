import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { setWorkTags } from '../src/library/tags.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
const app = createApp(sequelize)
const ids: Record<string, string> = {}
let reader: Awaited<ReturnType<typeof userWithToken>>

async function book(title: string, author: string, tags: string[], series?: string) {
  const w = await addWork(sequelize, { title, contributors: [{ name: author, role: 'author' }], series: series ? [{ name: series, position: '1' }] : [] } as Parameters<typeof addWork>[1])
  ids[title] = w.get('id') as string
  await setWorkTags(ids[title], tags)
}
const similar = async (title: string, who = reader) => (await request(app).get(`/api/v2/works/${ids[title]}/similar`).set(who.auth).expect(200)).body.works as { title: string; shares: { author: string | null; tags: string[] } }[]

beforeAll(async () => {
  reader = await userWithToken('reader', 'user')
  await book('Deep Water', 'Ann Reed', ['fiction', 'lighthouses', 'storms'], 'Coast')
  await book('Deeper Water', 'Ann Reed', ['fiction', 'lighthouses', 'storms'], 'Coast')
  await book('The Lamp', 'Bo Finn', ['fiction', 'lighthouses'])
  await book('Tax Law', 'Cy Dunn', ['reference'])
  await book('Inland', 'Ann Reed', ['fiction'])
  for (let i = 0; i < 12; i++) await book(`Plain ${i}`, `Writer ${i}`, ['fiction'])
  for (let i = 0; i < 6; i++) await book(`Reed ${i}`, 'Dee Reed', ['harbours'])
})

describe('more like this', () => {
  it('puts a rare shared tag above one that every book has, and says what is shared', async () => {
    const list = await similar('Deep Water')
    expect(list.findIndex((w) => w.title === 'The Lamp')).toBeLessThan(2)
    expect(list.find((w) => w.title === 'The Lamp')!.shares).toEqual({ author: null, tags: ['lighthouses', 'fiction'] })
    expect(list.find((w) => w.title === 'Inland')!.shares.author).toBe('Ann Reed')
    expect(list.length).toBeLessThanOrEqual(12)
  })

  it('leaves out the book itself, its series and books with nothing in common', async () => {
    const titles = (await similar('Deep Water')).map((w) => w.title)
    for (const t of ['Deep Water', 'Deeper Water', 'Tax Law']) expect(titles).not.toContain(t)
    expect(await similar('Tax Law')).toEqual([])
  })

  it('does not let one author fill the list', async () => {
    expect((await similar('Reed 0')).length).toBe(4)
  })

  it('shows only books this person may see', async () => {
    const limited = await userWithToken('limited', 'user')
    await limited.user.update({ hiddenTags: ['lighthouses'] })
    expect((await similar('Inland', limited)).map((w) => w.title)).not.toContain('The Lamp')
    await request(app).get(`/api/v2/works/${ids['Deep Water']}/similar`).set(limited.auth).expect(404)
    await request(app).get('/api/v2/works/nonsense/similar').set(reader.auth).expect(404)
    await request(app).get(`/api/v2/works/${ids['Deep Water']}/similar`).expect(401)
  })
})
