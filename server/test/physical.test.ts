import { scanStep } from '@biblionox/api-client'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { createApp } from '../src/app.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { Edition, Holding, Library, Loan, Work } from '../src/model/index.js'
import { isbn10to13, isbn13to10, parseCode } from '../src/physical/isbn.js'
import { defineLoanJobs, LOAN_REMINDER_JOB } from '../src/physical/jobs.js'
import { labelSheet } from '../src/physical/labels.js'
import { freshDatabase, userWithToken } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>
let admin: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
const queue = new JobQueue()

beforeAll(async () => {
  sequelize = await freshDatabase()
  defineLoanJobs(queue, undefined)
  app = createApp(sequelize, { queue })
  admin = await userWithToken('admin')
  guest = await userWithToken('guest', 'guest')
})
afterAll(() => sequelize.close())

describe('barcodes and ISBNs', () => {
  it('reads ISBN-13, ISBN-10, hyphens, add-ons and copy labels', () => {
    expect(parseCode('978-0-306-40615-7')).toMatchObject({ kind: 'isbn', value: '9780306406157', isbn10: '0306406152' })
    expect(parseCode('0306406152')).toMatchObject({ kind: 'isbn', value: '9780306406157' })
    expect(parseCode('ISBN 0-8044-2957-X')).toMatchObject({ kind: 'isbn', value: '9780804429573' })
    expect(parseCode('978030640615752499')).toMatchObject({ kind: 'isbn', value: '9780306406157' })
    expect(parseCode('9780306406158').kind).toBe('other')
    expect(parseCode('012345678905').kind).toBe('other')
    expect(parseCode('https://books.example.com/copy/0b9e4f9c-1111-4222-8333-944455556666')).toEqual({ kind: 'copy', value: '0b9e4f9c-1111-4222-8333-944455556666' })
    expect(isbn10to13('080442957X')).toBe('9780804429573')
    expect(isbn13to10('9790000000001')).toBeUndefined()
  })
})

describe('physical library', () => {
  let shelfA = ''
  let shelfB = ''
  let copyId = ''

  it('builds rooms and shelves', async () => {
    await Library.create({ name: 'Shelves at home', type: 'physical', folders: [] })
    const room = await request(app).post('/api/v2/physical/rooms').set(admin.auth).send({ name: 'Study' })
    expect(room.status).toBe(201)
    shelfA = (await request(app).post(`/api/v2/physical/rooms/${room.body.id}/shelves`).set(admin.auth).send({ name: 'Top' })).body.id
    shelfB = (await request(app).post(`/api/v2/physical/rooms/${room.body.id}/shelves`).set(admin.auth).send({ name: 'Bottom', position: 1 })).body.id
    const list = await request(app).get('/api/v2/physical/rooms').set(guest.auth)
    expect(list.body.rooms[0].shelves.map((s: { name: string }) => s.name)).toEqual(['Top', 'Bottom'])
    expect((await request(app).post('/api/v2/physical/rooms').set(guest.auth).send({ name: 'No' })).status).toBe(403)
  })

  it('adds a scanned book, a second copy, and a paper copy of an ebook', async () => {
    const lookup = await request(app).post('/api/v2/physical/lookup').set(admin.auth).send({ code: '978-0-306-40615-7' })
    expect(lookup.body.code.kind).toBe('isbn')
    expect(lookup.body.existing).toEqual([])
    const first = await request(app)
      .post('/api/v2/physical/copies')
      .set(admin.auth)
      .send({ isbn: '9780306406157', candidate: { title: 'The Lantern Orchard', authors: ['Mira Vale'], publisher: 'Sample House', provider: 'test' }, shelfId: shelfA })
    expect(first.status).toBe(201)
    expect(first.body.newWork).toBe(true)
    copyId = first.body.holdingId
    const second = await request(app).post('/api/v2/physical/copies').set(admin.auth).send({ isbn: '0306406152', condition: 'worn' })
    expect(second.body).toMatchObject({ workId: first.body.workId, editionId: first.body.editionId, newWork: false })

    const ebook = await addWork(sequelize, { title: 'Salt Roads', editions: [{ format: 'ebook', isbn: '9780804429573' }] })
    const paper = await request(app).post('/api/v2/physical/copies').set(admin.auth).send({ isbn: '080442957X' })
    expect(paper.body).toMatchObject({ workId: ebook.get('id'), newWork: false })
    const again = await request(app).post('/api/v2/physical/lookup').set(admin.auth).send({ code: '9780804429573' })
    expect(again.body.existing.map((e: { format: string }) => e.format).sort()).toEqual(['ebook', 'physical'])

    expect((await request(app).post('/api/v2/physical/copies').set(admin.auth).send({ isbn: '12345' })).status).toBe(400)
  })

  it('undoes a scan, taking only what that scan created', async () => {
    const path = '/api/v2/physical/copies'
    const fresh = (await request(app).post(path).set(admin.auth).send({ title: 'Scanned By Mistake' })).body
    const second = (await request(app).post(path).set(admin.auth).send({ workId: fresh.workId })).body
    expect((await request(app).delete(`${path}/${second.holdingId}?undo=true`).set(guest.auth)).status).toBe(403)
    expect((await request(app).delete(`${path}/${second.holdingId}?undo=true`).set(admin.auth)).status).toBe(204)
    expect(await Work.findByPk(fresh.workId)).toBeTruthy()
    expect((await request(app).delete(`${path}/${fresh.holdingId}?undo=true`).set(admin.auth)).status).toBe(204)
    expect(await Work.findByPk(fresh.workId)).toBeNull()

    // A printed copy of an ebook goes; the ebook stays.
    const ebook = await addWork(sequelize, { title: 'Kept Ebook', editions: [{ format: 'ebook', isbn: '9780306406164' }] })
    const paper = (await request(app).post(path).set(admin.auth).send({ workId: ebook.get('id') })).body
    await request(app).delete(`${path}/${paper.holdingId}?undo=true`).set(admin.auth)
    expect(await Work.findByPk(ebook.get('id') as string)).toBeTruthy()
    expect(await Edition.count({ where: { workId: ebook.get('id') as string } })).toBe(1)
  })

  it('says what to do with each code scanned in a row', () => {
    const none = { candidates: [], existing: [] }
    const isbn = { kind: 'isbn' as const, value: '9780306406157' }
    expect(scanStep({ ...none, code: isbn })).toMatchObject({ kind: 'unknown' })
    expect(scanStep({ ...none, code: isbn, existing: [{ workId: 'w', title: 'T', format: 'physical', physicalCopies: 1 }] })).toMatchObject({ kind: 'owned', title: 'T' })
    expect(scanStep({ ...none, code: isbn, existing: [{ workId: 'w', title: 'T', format: 'ebook', physicalCopies: 0 }] })).toMatchObject({ kind: 'add', title: 'T' })
    expect(scanStep({ ...none, code: isbn, candidates: [{ title: 'C', provider: 'p' }] })).toMatchObject({ kind: 'add', title: 'C', input: { candidate: { title: 'C' } } })
    expect(scanStep({ ...none, code: { kind: 'other', value: 'x' } })).toMatchObject({ kind: 'other' })
  })

  it('records what someone knows about a copy, and carries it through CSV', async () => {
    const path = '/api/v2/physical/copies'
    const added = (await request(app).post(path).set(admin.auth).send({ title: 'Signed Thing' })).body
    const one = `${path}/${added.holdingId}`
    const set = await request(app).patch(one).set(admin.auth).send({ boughtOn: '2024-02-29', price: '12.5', currency: 'eur', signed: true, note: '=from a fair,\nwith a "dust jacket"' })
    expect(set.body).toMatchObject({ boughtOn: '2024-02-29', price: 12.5, currency: 'EUR', signed: true, firstEdition: false })

    for (const bad of [{ boughtOn: '2023-02-29' }, { price: -1 }, { price: 'lots' }, { currency: 'euro' }, { note: 'x'.repeat(1001) }]) {
      expect((await request(app).patch(one).set(admin.auth).send(bad)).status).toBe(400)
    }
    expect((await request(app).patch(one).set(guest.auth).send({ signed: false })).status).toBe(403)
    // What was paid and the note are not for guests, on the copy, in the list or in the file.
    expect((await request(app).get(one).set(guest.auth)).body).toMatchObject({ signed: true, price: null, note: null, boughtOn: null })
    const listed = (await request(app).get(path).set(guest.auth)).body.copies.find((c: { id: string }) => c.id === added.holdingId)
    expect(listed).toMatchObject({ signed: true, price: null, currency: null, note: null })
    expect((await request(app).get('/api/v2/physical/csv').set(guest.auth)).text).not.toContain('from a fair')

    // A change to one field leaves the others, and an empty one clears.
    const after = await request(app).patch(one).set(admin.auth).send({ price: '', firstEdition: true })
    expect(after.body).toMatchObject({ price: null, currency: 'EUR', signed: true, firstEdition: true })

    const csv = (await request(app).get('/api/v2/physical/csv').set(admin.auth)).text
    expect(csv).toContain('bought_on,price,currency,signed,first_edition,note')
    const lines = csv.split('\r\n')
    const line = csv.slice(csv.indexOf(`"${added.holdingId}"`)).split('\r\n')[0]
    await request(app).delete(one).set(admin.auth)
    const back = `${lines[0]}\r\n${line}\r\n`
    const preview = await request(app).post('/api/v2/physical/csv/preview').set(admin.auth).send({ csv: back })
    expect(preview.body.rows[0]).toMatchObject({ status: 'ready' })
    await request(app).post('/api/v2/physical/csv').set(admin.auth).send({ csv: back, selection: [2] })
    expect((await request(app).get(one).set(admin.auth)).body).toMatchObject({ boughtOn: '2024-02-29', currency: 'EUR', signed: true, firstEdition: true, note: '=from a fair,\nwith a "dust jacket"' })

    const wrong = await request(app).post('/api/v2/physical/csv/preview').set(admin.auth).send({ csv: 'copy_id,isbn,title,bought_on\r\nabc,,T,yesterday\r\n' })
    expect(wrong.body.rows[0]).toMatchObject({ status: 'error', problem: 'Give the date bought as year-month-day' })
  })

  it('moves copies between shelves and keeps shelf names in step', async () => {
    const copy = (await request(app).get(`/api/v2/physical/copies/${copyId}`).set(admin.auth)).body
    expect(copy).toMatchObject({ room: 'Study', shelf: 'Top', title: 'The Lantern Orchard' })
    await request(app).patch(`/api/v2/physical/copies/${copyId}`).set(admin.auth).send({ shelfId: shelfB })
    await request(app).patch(`/api/v2/physical/shelves/${shelfB}`).set(admin.auth).send({ name: 'Lowest' })
    expect((await request(app).get(`/api/v2/physical/copies/${copyId}`).set(admin.auth)).body.shelf).toBe('Lowest')
    const onShelf = await request(app).get(`/api/v2/physical/copies?shelfId=${shelfB}`).set(admin.auth)
    expect(onShelf.body.copies.map((c: { id: string }) => c.id)).toEqual([copyId])
    await request(app).delete(`/api/v2/physical/shelves/${shelfB}`).set(admin.auth)
    expect((await request(app).get(`/api/v2/physical/copies/${copyId}`).set(admin.auth)).body).toMatchObject({ shelfId: null, shelf: null })
  })

  it('lends, lists, reminds and returns', async () => {
    const due = new Date(Date.now() - 86_400_000).toISOString()
    const loan = await request(app).post(`/api/v2/physical/copies/${copyId}/lend`).set(admin.auth).send({ borrower: 'Neighbour', dueAt: due, contact: 'phone' })
    expect(loan.status).toBe(201)
    expect((await request(app).post(`/api/v2/physical/copies/${copyId}/lend`).set(admin.auth).send({ borrower: 'Other' })).status).toBe(400)
    const overdue = await request(app).get('/api/v2/physical/loans?status=overdue').set(admin.auth)
    expect(overdue.body.loans).toHaveLength(1)
    expect(overdue.body.loans[0].title).toBe('The Lantern Orchard')

    await queue.enqueue(LOAN_REMINDER_JOB, {})
    // drain() alone runs due jobs; start() would add a background poller racing it.
    await queue.drain()
    expect((await Loan.findByPk(loan.body.id))!.get('remindedAt')).not.toBeNull()

    const back = await request(app).post(`/api/v2/physical/loans/${loan.body.id}/return`).set(admin.auth)
    expect(back.body.returnedAt).not.toBeNull()
    expect((await request(app).post(`/api/v2/physical/loans/${loan.body.id}/return`).set(admin.auth)).status).toBe(400)
    const scanned = await request(app).post('/api/v2/physical/lookup').set(admin.auth).send({ code: `http://localhost/copy/${copyId}` })
    expect(scanned.body.copy.history).toHaveLength(1)
  })

  it('prints QR labels', async () => {
    const svg = await request(app).get(`/api/v2/physical/copies/${copyId}/label.svg`).set(admin.auth)
    expect(svg.headers['content-type']).toMatch(/svg/)
    const sheet = await request(app).post('/api/v2/physical/labels').set(admin.auth).send({ copyIds: [copyId] })
    expect(sheet.text).toContain('The Lantern Orchard')
    expect(sheet.text).toContain('<svg')
    expect(await labelSheet('https://example.com', [{ id: 'x', title: '<b>' }])).toContain('&lt;b&gt;')
  })

  it('previews, selectively imports, and round-trips distinct physical copies', async () => {
    const csv = [
      'copy_id,isbn,barcode,title,authors,room,shelf,condition',
      'import-A,9780140328721,,"A title, with a comma","Vale, Mira;Jo Doe",Study,Top,',
      'import-B,0140328726,,A title,,,,"good"',
      'import-B,0140328726,,Duplicate,,,,',
      'bad,invalid,,Bad,,,,',
      ',,personal-barcode,Barcode title,,,,'
    ].join('\r\n')
    const path = '/api/v2/physical/csv'
    expect((await request(app).post(path + '/preview').set(guest.auth).send({ csv })).status).toBe(403)
    const preview = await request(app).post(path + '/preview').set(admin.auth).send({ csv })
    expect(preview.status).toBe(200)
    expect(preview.body.rows.map((row: { status: string }) => row.status)).toEqual(['ready', 'ready', 'error', 'error', 'ready'])
    const body = { csv, selection: [2, 3, 6] }
    const imported = await request(app).post(path).set(admin.auth).send(body)
    expect(imported.status).toBe(200)
    expect(imported.body.rows.map((row: { status: string }) => row.status)).toEqual(['added', 'added', 'added'])
    const ids = imported.body.rows.map((row: { id: string }) => row.id)
    const holdings = await Promise.all(ids.map((id: string) => Holding.findByPk(id)))
    expect(holdings[0]?.get('editionId')).toBe(holdings[1]?.get('editionId'))
    expect(holdings[0]?.get('shelfId')).toBe(shelfA)
    expect(holdings[1]?.get('condition')).toBe('good')
    expect((await request(app).post(`/api/v2/physical/copies/${ids[0]}/lend`).set(admin.auth).send({ borrower: 'Separate borrower' })).status).toBe(201)
    expect((await request(app).get(`/api/v2/physical/copies/${ids[1]}`).set(admin.auth)).body.loan).toBeNull()
    const replay = await request(app).post(path).set(admin.auth).send(body)
    expect(replay.body.rows.map((row: { status: string }) => row.status)).toEqual(['existing', 'existing', 'existing'])
    const exported = await request(app).get('/api/v2/physical/csv').set(admin.auth)
    expect(exported.status).toBe(200)
    expect(exported.text).toContain('"A title, with a comma"')
    expect(exported.text).toContain('"Vale, Mira|Jo Doe"')
    expect(exported.text).not.toContain('Separate borrower')
    for (const id of ids) expect(exported.text).toContain(id)
    const roundTrip = await request(app).post(path + '/preview').set(admin.auth).send({ csv: exported.text })
    expect(roundTrip.body.rows.every((row: { status: string }) => row.status === 'existing')).toBe(true)
  })
})
