import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { scanLibrary } from '../src/library/scan.js'
import { Library, UserLibraryGrant } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

let sequelize: Sequelize
let admin: Awaited<ReturnType<typeof userWithToken>>
let guest: Awaited<ReturnType<typeof userWithToken>>
const app = createApp()
const root = tempDir('periodicals')

beforeAll(async () => {
  sequelize = await freshDatabase()
  admin = await userWithToken('publisher')
  guest = await userWithToken('subscriber', 'guest')
  await guest.user.update({ allLibraries: false })
})

afterAll(async () => {
  await sequelize?.close()
  rmSync(root, { recursive: true, force: true })
})

function fixture(title: string, name: string) {
  mkdirSync(path.join(root, title), { recursive: true })
  writeFileSync(path.join(root, title, name), '%PDF-1.7')
}

describe('periodical libraries', () => {
  it('indexes dated issues, preserves independent reading progress, and enforces library access', async () => {
    fixture('Moon Review', '2026-11-23 - Winter Special.pdf')
    fixture('Moon Review', '2026-01-15 Vol. 2 Issue 7.pdf')
    fixture('River Review', '2026-01-10 Vol. 2 Issue 7.pdf')
    fixture('River Review', '2026-02-31.pdf')
    fixture('River Review', 'Archived January Edition.epub')
    writeFileSync(path.join(root, 'River Review', 'Archived January Edition.issue.json'), JSON.stringify({ issueDate: '2025-06-01', title: 'Archive issue' }))
    const library = await Library.create({ name: 'Magazines', type: 'periodicals', folders: [root] })
    const libraryId = String(library.get('id'))
    const first = await scanLibrary(sequelize, libraryId)
    expect(first).toMatchObject({ added: 4, known: 0, problems: [expect.stringContaining('publication date')] })
    expect(await scanLibrary(sequelize, libraryId)).toMatchObject({ added: 0, known: 4 })

    const regular = await addWork(sequelize, { title: 'Alpha', series: [{ name: 'Moon Review', position: '1' }] })
    const list = await request(app).get(`/api/v2/periodicals/${libraryId}`).set(admin.auth).expect(200)
    expect(list.body.issues.map((issue: { title: string }) => issue.title)).toEqual(['Winter Special', 'Moon Review — Issue 7', 'River Review — Issue 7', 'Archive issue'])
    const moon = list.body.publications.find((row: { title: string }) => row.title === 'Moon Review')
    const restricted = await request(app).get(`/api/v2/periodicals/${libraryId}`).set(guest.auth).expect(404)
    expect(restricted.body.issues).toBeUndefined()

    await UserLibraryGrant.create({ userId: guest.id, libraryId })
    const page = await request(app).get(`/api/v2/periodicals/${libraryId}`).query({ seriesId: moon.id, limit: 1, offset: 1 }).set(guest.auth).expect(200)
    expect(page.body.total).toBe(2)
    expect(page.body.issues).toEqual([expect.objectContaining({ volume: '2', issueLabel: '7', issueDate: '2026-01-15' })])
    expect(list.body.issues[0]).toMatchObject({ issueLabel: null, volume: null, issueDate: '2026-11-23' })

    const ids = list.body.issues.map((row: { id: string }) => row.id)
    const before = await request(app).get(`/api/v2/works/${ids[0]}`).set(guest.auth).expect(200)
    await request(app).post('/api/v2/progress').set(guest.auth).send({ holdingId: before.body.editions[0].holdings[0].id, fraction: 0.4 }).expect(201)
    const firstWork = await request(app).get(`/api/v2/works/${ids[0]}`).set(guest.auth).expect(200)
    const secondWork = await request(app).get(`/api/v2/works/${ids[1]}`).set(guest.auth).expect(200)
    expect([firstWork.body, secondWork.body].flatMap((work) => Object.values(work.progress))).toEqual([expect.objectContaining({ fraction: 0.4 })])
    const search = await request(app).get(`/api/v2/periodicals/${libraryId}`).query({ q: 'river' }).set(guest.auth).expect(200)
    expect(search.body.issues.map((row: { title: string }) => row.title)).toEqual(['River Review — Issue 7', 'Archive issue'])
    expect((await request(app).get(`/api/v2/works/${regular.get('id')}`).set(admin.auth).expect(200)).body.series).toEqual([expect.objectContaining({ name: 'Moon Review', position: '1' })])
  })
})
