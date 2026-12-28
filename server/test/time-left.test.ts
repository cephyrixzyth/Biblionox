import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { saveSettings } from '../src/library/listening.js'
import { recordProgress } from '../src/library/progress.js'
import { BookTextFile, Edition, File, Holding, Library, ProgressEvent, ReadingSession, User, Work } from '../src/model/index.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let auth: Record<string, string>
let userId = ''
const ids: Record<string, { work: string; holding: string }> = {}

const DAY = 86_400_000
const ago = (days: number) => new Date(Date.now() - days * DAY)

async function sit(title: string, daysAgo: number, minutes: number, from: number, to: number, kind: 'read' | 'listen' = 'read') {
  const start = ago(daysAgo)
  await ReadingSession.create({ userId, holdingId: ids[title].holding, kind, startedAt: start, endedAt: new Date(start.getTime() + minutes * 60_000), seconds: minutes * 60, fromFraction: from, toFraction: to })
}

async function place(title: string, fraction: number) {
  await recordProgress({ userId, holdingId: ids[title].holding, fraction }, undefined, { journal: false })
}

const estimate = async (title: string, who = auth) => {
  const res = await request(app).get(`/api/v2/journal/works/${ids[title].work}/time-left`).set(who)
  return { status: res.status, holding: res.body.holdings?.[ids[title].holding] }
}

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  const lib = (await Library.create({ name: 'Books', type: 'books', folders: ['/books'] })).get('id') as string
  const make = async (title: string, format: 'ebook' | 'audiobook') => {
    const w = (await addWork(sequelize, {
      title,
      contributors: [{ name: 'Ada Example', role: 'author' }],
      editions: [{ format, ...(format === 'audiobook' ? { durationSec: 36_000 } : {}), holdings: [{ kind: 'local', libraryId: lib, files: [{ path: `/books/${title}.${format === 'ebook' ? 'epub' : 'mp3'}` }] }] }]
    })) as Work
    const workId = w.get('id') as string
    const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId } }] })
    ids[title] = { work: workId, holding: h!.get('id') as string }
  }
  for (const t of ['Long', 'New', 'Other']) await make(t, 'ebook')
  await make('Heard', 'audiobook')
  const u = await userWithToken('reader', 'user')
  userId = u.id
  auth = u.auth
})
afterAll(() => sequelize.close())
beforeEach(async () => {
  await ReadingSession.destroy({ where: {} })
  await ProgressEvent.destroy({ where: {} })
  await BookTextFile.destroy({ where: {} })
})

/** A book of about `chars` characters, as the search index records it. */
async function sized(title: string, chars: number) {
  const file = await File.findOne({ where: { holdingId: ids[title].holding } })
  await BookTextFile.create({ fileId: file!.get('id'), workId: ids[title].work, status: 'done', passages: Math.round(chars / 1100), indexedAt: new Date() })
}

describe('time left', () => {
  it('goes by this book when there is enough of it', async () => {
    // Two half hours covered a fifth of the book, so the whole book is five hours.
    await sit('Long', 2, 30, 0, 0.1)
    await sit('Long', 1, 30, 0.1, 0.2)
    await place('Long', 0.2)
    const { holding } = await estimate('Long')
    expect(holding.basis).toBe('book')
    expect(holding.secondsForBook).toBe(18_000)
    expect(holding.secondsLeft).toBe(14_400)
    // Four hours left at half an hour on two days of the last three.
    expect(holding.finishInDays).toBe(12)
  })

  it('says nothing with too little to go on', async () => {
    await sit('Long', 0, 3, 0, 0.01)
    await place('Long', 0.01)
    const { holding } = await estimate('Long')
    expect(holding).toBeUndefined()
  })

  it('ignores jumps and sittings with no time', async () => {
    await sit('Long', 3, 30, 0, 0.1)
    await sit('Long', 2, 30, 0.1, 0.2)
    // Skipping to the back of the book and back again is not reading.
    await sit('Long', 1, 2, 0.2, 0.9)
    await sit('Long', 1, 0, 0.2, 0.25)
    await place('Long', 0.2)
    expect((await estimate('Long')).holding.secondsForBook).toBe(18_000)
  })

  it('falls back to the pace across other books', async () => {
    await sized('Other', 660_000)
    await sized('New', 330_000)
    // 660,000 characters at a tenth every half hour is 36.7 a second.
    await sit('Other', 2, 30, 0, 0.1)
    await sit('Other', 1, 30, 0.1, 0.2)
    await place('New', 0.5)
    const { holding } = await estimate('New')
    expect(holding.basis).toBe('average')
    expect(holding.secondsForBook).toBe(9000)
    expect(holding.secondsLeft).toBe(4500)
  })

  it('gives no date without recent reading', async () => {
    await sit('Long', 60, 30, 0, 0.1)
    await sit('Long', 59, 30, 0.1, 0.2)
    await place('Long', 0.2)
    const { holding } = await estimate('Long')
    expect(holding.secondsLeft).toBe(14_400)
    expect(holding.finishInDays).toBeNull()
  })

  it('takes an audiobook at its playback speed', async () => {
    await saveSettings(userId, ids['Heard'].work, { speed: 2 })
    await place('Heard', 0.5)
    const { holding } = await estimate('Heard')
    expect(holding).toMatchObject({ basis: 'audio', secondsForBook: 18_000, secondsLeft: 9000, finishInDays: null })
    await saveSettings(userId, ids['Heard'].work, { speed: null })
  })

  it('hides books a person may not see', async () => {
    const other = await userWithToken('shut-out', 'user')
    await User.update({ allLibraries: false }, { where: { id: other.id } })
    expect((await estimate('Long', other.auth)).status).toBe(404)
  })
})

describe('time to read', () => {
  it('lists unfinished books with what is left of each', async () => {
    await place('Heard', 0.9)
    await sit('Long', 2, 30, 0, 0.1)
    await sit('Long', 1, 30, 0.1, 0.2)
    await place('Long', 0.2)
    await place('New', 0.3)
    const res = await request(app).get('/api/v2/journal/time-to-read').set(auth).expect(200)
    const books = res.body.books as { work: { title: string }; secondsLeft: number }[]
    // "New" has nothing to estimate from, so it is left out.
    expect(books.map((b) => [b.work.title, b.secondsLeft]).sort()).toEqual([['Heard', 3600], ['Long', 14_400]])
  })

  it('leaves out books in libraries a person may not use', async () => {
    await place('Heard', 0.9)
    await User.update({ allLibraries: false }, { where: { id: userId } })
    try {
      const res = await request(app).get('/api/v2/journal/time-to-read').set(auth).expect(200)
      expect(res.body.books).toEqual([])
    } finally {
      await User.update({ allLibraries: true }, { where: { id: userId } })
    }
  })
})

describe('the Home row', () => {
  it('is there once a book is under way, and can be hidden like any row', async () => {
    const rows = async () => ((await request(app).get('/api/v2/home').set(auth).expect(200)).body.rows as { id: string }[]).map((r) => r.id)
    expect(await rows()).not.toContain('time-to-read')
    await place('Long', 0.2)
    expect(await rows()).toContain('time-to-read')
  })
})
