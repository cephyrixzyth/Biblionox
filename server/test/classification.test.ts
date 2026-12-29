import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { cleanDdc, cleanLcc, lccKey, lccPrefix } from '../src/library/classification.js'
import { recordProvider } from '../src/library/metadata.js'
import { Library, UserLibraryGrant } from '../src/model/index.js'
import { toCandidate } from '../src/plugins/builtin/open-library.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Awaited<ReturnType<typeof freshDatabase>>
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let reader: Awaited<ReturnType<typeof userWithToken>>
const id: Record<string, string> = {}

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize)
  admin = await userWithToken('admin')
  reader = await userWithToken('reader', 'user')
  const mine = (await Library.create({ name: 'Books', type: 'books', folders: [] })).get('id') as string
  const other = (await Library.create({ name: 'Other', type: 'books', folders: [] })).get('id') as string
  const make = async (title: string, libraryId: string, ddc?: string, lcc?: string) => {
    const work = await addWork(sequelize, { title, editions: [{ format: 'ebook', holdings: [{ kind: 'local', libraryId, files: [] }] }] })
    id[title] = work.get('id') as string
    if (ddc) await recordProvider('work', id[title], 'builtin.open-library', 'ddc', ddc)
    if (lcc) await recordProvider('work', id[title], 'builtin.open-library', 'lcc', lcc)
  }
  await make('Tides', mine, '551.46', 'GC301.2 .A5 2001')
  await make('Whales', mine, '599.5', 'QL737.C4 E45')
  await make('Harbour', mine, '823.914', 'PR6045 .O72')
  await make('Proofs', mine, '510', 'QA9 .B3')
  await make('Machines', mine, '005.133', 'QA76.73 .J38')
  await make('Nothing', mine)
  await make('Hidden', other, '596', 'QL605')
  await reader.user.update({ allLibraries: false })
  await UserLibraryGrant.create({ userId: reader.id, libraryId: mine })
})
afterAll(() => sequelize.close())

const titles = async (query: string) => (await request(app).get(`/api/v2/works?${query}`).set(admin.auth)).body.works.map((w: { title: string }) => w.title)

describe('class numbers', () => {
  it('reads them as catalogues write them, and refuses the rest', () => {
    expect(['823/.912 22', '823.9/12', '005.133', '[Fic]', '82', '8231', "813'.54", '  510 '].map(cleanDdc)).toEqual(['823.912', '823.912', '005.133', undefined, undefined, undefined, '813.54', '510'])
    expect(['PR-6045.00000000.O72 T6 2005', 'QA76.73.J38 2005', 'qa9 .b3', 'PZ7.R79835 Har 1999', 'fiction', 'MLCS 83', '1234'].map(cleanLcc)).toEqual(['PR6045 .O72 T6 2005', 'QA76.73 .J38 2005', 'QA9 .B3', 'PZ7 .R79835 HAR 1999', undefined, undefined, undefined])
  })

  it('sorts call numbers as the shelves do', () => {
    const order = ['Q1 .A2', 'QA9 .B3', 'QA76 .A1', 'QA76.6 .C2', 'QA76.73 .J38', 'QA76.73 .J4', 'QA100 .A1', 'QL737 .C4', 'QL1001 .A1']
    expect([...order].reverse().sort((a, b) => (lccKey(a)! < lccKey(b)! ? -1 : 1))).toEqual(order)
    expect(lccKey('QA76.73 .J38')!.startsWith(lccPrefix('QA76')!)).toBe(true)
    expect(lccKey('QA760 .J38')!.startsWith(lccPrefix('QA76')!)).toBe(false)
    expect(lccPrefix('nonsense')).toBeUndefined()
  })

  it('come with a match from Open Library', () => {
    expect(toCandidate({ title: 'Harbour', ddc: ['823.914'], lcc_sort: 'PR-6045.00000000.O72' }, {})).toMatchObject({ ddc: '823.914', lcc: 'PR6045 .O72' })
  })
})

describe('the library by class', () => {
  it('filters and orders by them, books without one last', async () => {
    expect(await titles('ddc=5&sort=ddc')).toEqual(['Proofs', 'Tides', 'Hidden', 'Whales'])
    expect(await titles('ddc=599.5')).toEqual(['Whales'])
    expect(await titles('lcc=Q&sort=lcc')).toEqual(['Proofs', 'Machines', 'Hidden', 'Whales'])
    expect(await titles('lcc=qa')).toEqual(['Machines', 'Proofs'])
    expect(await titles('lcc=QA76')).toEqual(['Machines'])
    expect((await titles('sort=ddc')).at(-1)).toBe('Nothing')
    expect((await request(app).get('/api/v2/works?ddc=x').set(admin.auth)).status).toBe(400)
    expect((await request(app).get('/api/v2/works?lcc=%25').set(admin.auth)).status).toBe(400)
  })

  it('counts each level, for the books a person can see', async () => {
    const level = async (q: string, who = admin) => (await request(app).get(`/api/v2/library/classes?${q}`).set(who.auth)).body
    expect(await level('scheme=ddc')).toEqual({ books: 6, classes: [{ code: '0', books: 1 }, { code: '5', books: 4 }, { code: '8', books: 1 }] })
    expect((await level('scheme=ddc&at=59')).classes).toEqual([{ code: '596', books: 1 }, { code: '599', books: 1 }])
    expect((await level('scheme=ddc&at=59', reader)).classes).toEqual([{ code: '599', books: 1 }])
    expect((await level('scheme=lcc')).classes).toEqual([{ code: 'G', books: 1 }, { code: 'P', books: 1 }, { code: 'Q', books: 4 }])
    expect((await level('scheme=lcc&at=Q')).classes).toEqual([{ code: 'QA', books: 2 }, { code: 'QL', books: 2 }])
    expect(await level("scheme=lcc&at=';")).toEqual({ classes: [], books: 0 })
  })

  it("takes a person's own number over the match, and goes back when it is cleared", async () => {
    const patch = (body: object) => request(app).patch(`/api/v2/works/${id.Whales}/metadata`).set(admin.auth).send(body)
    expect((await patch({ ddc: 'whales' })).status).toBe(400)
    expect((await patch({ ddc: '639.97/95' })).body.effective.ddc).toBe('639.9795')
    expect(await titles('ddc=6')).toEqual(['Whales'])
    expect((await request(app).get(`/api/v2/works/${id.Whales}`).set(admin.auth)).body).toMatchObject({ ddc: '639.9795', lcc: 'QL737 .C4 E45' })
    await patch({ ddc: null })
    expect(await titles('ddc=599')).toEqual(['Whales'])
  })
})
