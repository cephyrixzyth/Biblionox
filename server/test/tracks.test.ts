import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { matchingBitrate, sameAac } from '../src/acquisition/media.js'
import { checkLength } from '../src/audio/tools.js'
import { mediaGroups } from '../src/housekeeping/inbox.js'
import { byPath, discOf } from '../src/library/natural.js'
import { scanLibrary } from '../src/library/scan.js'
import { File, Holding, Library } from '../src/model/index.js'
import { freshDatabase, tempDir } from './helpers.js'

/** Makes empty files under a new folder and returns the folder. */
function tree(files: string[]) {
  const root = tempDir('tracks')
  for (const f of files) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    writeFileSync(path.join(root, f), 'x')
  }
  return root
}
const names = (root: string, files: string[]) => files.map((f) => path.relative(root, f).split(path.sep).join('/'))

describe('track order', () => {
  it('reads disc numbers in folder names, and nothing else', () => {
    expect(discOf('CD 2')).toEqual({ book: '', disc: 2 })
    expect(discOf('Disc02')).toEqual({ book: '', disc: 2 })
    expect(discOf('Some Book - Disk 3')).toEqual({ book: 'Some Book', disc: 3 })
    expect(discOf('Some Book (CD 10)')).toEqual({ book: 'Some Book', disc: 10 })
    expect(discOf('Discworld 2')).toBeNull()
    expect(discOf('ABCD 2')).toBeNull()
    expect(discOf('Part 2')).toBeNull()
  })

  it('sorts by number, folder by folder', () => {
    expect(['a/10.mp3', 'a/2.mp3', 'a 2/1.mp3', 'a/1.mp3'].sort(byPath)).toEqual(['a/1.mp3', 'a/2.mp3', 'a/10.mp3', 'a 2/1.mp3'])
  })

  it('keeps unpadded tracks in the order they are numbered', async () => {
    const root = tree(['Book/1.mp3', 'Book/2.mp3', 'Book/10.mp3'])
    expect(names(root, (await mediaGroups(root))[0].files)).toEqual(['Book/1.mp3', 'Book/2.mp3', 'Book/10.mp3'])
  })

  it('takes a folder of discs as one book', async () => {
    const root = tree(['Author/Book/CD 10/01.mp3', 'Author/Book/CD 2/01.mp3', 'Author/Book/CD 2/02.mp3', 'Author/Book/CD 1/01.mp3'])
    mkdirSync(path.join(root, 'Author/Book/Scans'))
    const groups = await mediaGroups(root)
    expect(groups).toHaveLength(1)
    expect(names(root, [groups[0].path])).toEqual(['Author/Book'])
    expect(names(root, groups[0].files)).toEqual(['Author/Book/CD 1/01.mp3', 'Author/Book/CD 2/01.mp3', 'Author/Book/CD 2/02.mp3', 'Author/Book/CD 10/01.mp3'])
  })

  it.each([
    ['two books in an author folder', ['Author/First CD 1/01.mp3', 'Author/Second CD 2/01.mp3']],
    ['a book beside the discs', ['Author/CD 1/01.mp3', 'Author/CD 2/01.mp3', 'Author/Other Book/01.mp3']],
    ['the same disc twice', ['Author/CD 1/01.mp3', 'Author/Disc 1/01.mp3']],
    ['discs straight in the library folder', ['CD 1/01.mp3', 'CD 2/01.mp3']]
  ])('does not join %s', async (_what, files) => {
    const root = tree(files)
    expect(await mediaGroups(root)).toHaveLength(files.length)
  })
})

describe('joining files', () => {
  const aac = { codec: 'aac', profile: 'LC', rate: 44100, channels: 1, bitrate: 64_500 }
  it('keeps the sound as it is only when every file holds the same kind', () => {
    expect(sameAac(['a.m4a', 'b.m4b'], [aac, aac])).toBe(true)
    expect(sameAac(['a.m4a', 'b.m4b'], [aac, { ...aac, rate: 22050 }])).toBe(false)
    expect(sameAac(['a.m4a', 'b.m4b'], [aac, null])).toBe(false)
    expect(sameAac(['a.aac', 'b.aac'], [aac, aac])).toBe(false)
  })
  it('picks a bit rate no lower than the files have', () => {
    expect(matchingBitrate([aac])).toBe('64k')
    expect(matchingBitrate([aac, { ...aac, bitrate: 110_000 }])).toBe('128k')
    expect(matchingBitrate([{ ...aac, bitrate: 320_000 }])).toBe('192k')
    expect(matchingBitrate([null])).toBe('64k')
  })
  it('refuses a result that lost part of the book', () => {
    expect(() => checkLength(3600, 3604, 1)).not.toThrow()
    expect(() => checkLength(3000, 3600, 10)).toThrow(/Nothing was changed/)
    expect(() => checkLength(null, 3600, 1)).toThrow()
  })
})

describe('rescanning', () => {
  let sequelize: Awaited<ReturnType<typeof freshDatabase>>
  beforeAll(async () => {
    sequelize = await freshDatabase()
  })
  afterAll(() => sequelize.close())

  const listed = async () => (await File.findAll({ order: [['trackIndex', 'ASC']] })).map((f) => path.basename(f.get('path') as string))
  const reorder = async (order: string[]) => {
    for (const f of await File.findAll()) await f.update({ trackIndex: order.indexOf(path.basename(f.get('path') as string)) + 1 })
  }

  it('repairs an alphabetical track order, and leaves an order someone chose', async () => {
    const root = tree(['Author/Book/1.mp3', 'Author/Book/2.mp3', 'Author/Book/10.mp3'])
    const lib = await Library.create({ name: 'Audio', type: 'audiobooks', folders: [root] })
    await scanLibrary(sequelize, lib.get('id') as string)
    expect(await Holding.count()).toBe(1)
    expect(await listed()).toEqual(['1.mp3', '2.mp3', '10.mp3'])

    await reorder(['1.mp3', '10.mp3', '2.mp3'])
    await scanLibrary(sequelize, lib.get('id') as string)
    expect(await listed()).toEqual(['1.mp3', '2.mp3', '10.mp3'])

    await reorder(['10.mp3', '1.mp3', '2.mp3'])
    await scanLibrary(sequelize, lib.get('id') as string)
    expect(await listed()).toEqual(['10.mp3', '1.mp3', '2.mp3'])
  })
})
