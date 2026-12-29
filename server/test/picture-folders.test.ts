import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'
import request from 'supertest'
import { afterAll, beforeEach, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { scanLibrary } from '../src/library/scan.js'
import { pathHash } from '../src/library/paths.js'
import { File, Library, LibraryExclusion, Series, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()
afterAll(() => sequelize.close())
let root: string
beforeEach(() => {
  root = tempDir('pictures')
})
const old = new Date(Date.now() - 3_600_000)
/** A folder of pictures, last changed an hour ago unless told otherwise. */
function pictures(folder: string, names: string[], when = old) {
  const dir = path.join(root, folder)
  mkdirSync(dir, { recursive: true })
  for (const n of names) writeFileSync(path.join(dir, n), `picture ${n}`)
  utimesSync(dir, when, when)
  return dir
}
const library = (settings: object = { packPictures: true }, type = 'comics') => Library.create({ name: `L${Math.random()}`, type, folders: [root], settings })
const scan = async (l: Library) => scanLibrary(sequelize, l.get('id') as string)

it('makes a comic from each folder of pictures, and leaves the pictures alone', async () => {
  const dir = pictures('Tin Harbour (2021)/Tin Harbour 002', ['1.jpg', '2.png', '10.webp', 'notes.txt'])
  const l = await library()
  const report = await scan(l)
  expect(report.problems).toEqual([])
  expect(report.added).toBe(1)
  const cbz = `${dir}.cbz`
  expect(Object.keys(unzipSync(readFileSync(cbz))).sort()).toEqual(['1.jpg', '10.webp', '2.png'])
  expect(readdirSync(dir)).toHaveLength(4)
  expect((await Work.findOne({ where: { title: 'Tin Harbour 002' } }))?.get('title')).toBe('Tin Harbour 002')
  expect((await Series.findOne({ where: { name: 'Tin Harbour' } }))).toBeTruthy()
  // Another scan finds it made.
  expect((await scan(l)).added).toBe(0)
  expect(await File.count({ where: { pathHash: pathHash(cbz) } })).toBe(1)
})

it('takes the details from a ComicInfo.xml among the pictures', async () => {
  const dir = pictures('Chapter 7', ['a.jpg', 'b.jpg', 'c.jpg'])
  writeFileSync(path.join(dir, 'ComicInfo.xml'), '<ComicInfo><Title>The Low Tide</Title><Series>Tin Harbour</Series><Number>7</Number></ComicInfo>')
  utimesSync(dir, old, old)
  await scan(await library())
  expect(await Work.count({ where: { title: 'The Low Tide' } })).toBe(1)
})

it('leaves folders that are not comics', async () => {
  pictures('Covers', ['cover.jpg', 'back.jpg'])
  const beside = pictures('Issues', ['1.jpg', '2.jpg', '3.jpg'])
  writeFileSync(path.join(beside, 'Issue 1.cbz'), 'x')
  utimesSync(beside, old, old)
  pictures('', ['1.jpg', '2.jpg', '3.jpg'])
  // Still being copied in.
  const fresh = pictures('Arriving', ['1.jpg', '2.jpg', '3.jpg'], new Date())
  await scan(await library())
  expect(existsSync(`${path.join(root, 'Covers')}.cbz`)).toBe(false)
  expect(existsSync(`${beside}.cbz`)).toBe(false)
  expect(existsSync(`${root}.cbz`)).toBe(false)
  expect(existsSync(`${fresh}.cbz`)).toBe(false)
})

it('does nothing unless the library is set to, nor for a comic taken out on purpose', async () => {
  const dir = pictures('Quiet', ['1.jpg', '2.jpg', '3.jpg'])
  await scan(await library({}))
  await scan(await library({ packPictures: true }, 'books'))
  expect(existsSync(`${dir}.cbz`)).toBe(false)
  await LibraryExclusion.create({ path: `${dir}.cbz`, pathHash: pathHash(`${dir}.cbz`), reason: 'test' })
  await scan(await library())
  expect(existsSync(`${dir}.cbz`)).toBe(false)
})

it('is switched on and off by an admin', async () => {
  const admin = await userWithToken('pic-admin')
  const l = await library({})
  const app = createApp(sequelize)
  const set = await request(app).patch(`/api/v2/admin/libraries/${l.get('id')}`).set(admin.auth).send({ packPictures: true })
  expect(set.status).toBe(200)
  expect(((await Library.findByPk(l.get('id') as string))!.get('settings') as { packPictures: boolean }).packPictures).toBe(true)
  expect(set.body.packPictures).toBe(true)
})
