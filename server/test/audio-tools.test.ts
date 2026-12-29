import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { defineAudioJobs } from '../src/audio/jobs.js'
import { clipArgs } from '../src/audio/clip.js'
import { chaptersFromSilences, chaptersPerFile, cleanMarks, ORIGINALS_DIR, probeAudio } from '../src/audio/tools.js'
import { JobQueue } from '../src/jobs/queue.js'
import { addWork } from '../src/library/catalog.js'
import { audioHoldingsToProbe } from '../src/library/scan.js'
import { Edition, File, Holding, Library, Work } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0

/** Makes a test MP3 of tones and pauses: [seconds, 'tone' | 'quiet'][]. */
function makeAudio(file: string, parts: [number, 'tone' | 'quiet'][]) {
  const inputs = parts.flatMap(([d, kind]) => ['-f', 'lavfi', '-i', kind === 'tone' ? `sine=frequency=440:duration=${d}:sample_rate=22050` : `anullsrc=r=22050:cl=mono:d=${d}`])
  const filter = `${parts.map((_, i) => `[${i}:a]aformat=sample_rates=22050:channel_layouts=mono[a${i}]`).join(';')};${parts.map((_, i) => `[a${i}]`).join('')}concat=n=${parts.length}:v=0:a=1[out]`
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', filter, '-map', '[out]', '-c:a', 'libmp3lame', '-b:a', '32k', file])
  if (r.status !== 0) throw new Error(String(r.stderr))
}

describe('chapter helpers', () => {
  it('gives marks ends, sorts them and starts the first at zero', () => {
    expect(cleanMarks([{ title: 'Two', start: 50 }, { title: ' One ', start: 3 }], 100)).toEqual([
      { title: 'One', start: 0, end: 50 },
      { title: 'Two', start: 50, end: 100 }
    ])
    expect(cleanMarks([{ start: 0 }], 10)[0].title).toBe('Chapter 1')
    expect(() => cleanMarks([], 10)).toThrow(/at least one/)
    expect(() => cleanMarks([{ start: 0 }, { start: 0.5 }], 10)).toThrow(/less than a second/)
    expect(() => cleanMarks([{ start: 0 }, { start: 20 }], 10)).toThrow(/after the end/)
  })

  it('splits book chapters over files', () => {
    const tracks = [{ start: 0, duration: 60 }, { start: 60, duration: 40 }] as never
    expect(chaptersPerFile([{ title: 'A', start: 0, end: 50 }, { title: 'B', start: 50, end: 100 }], tracks)).toEqual([
      [{ title: 'A', start: 0, end: 50 }, { title: 'B', start: 50, end: 60 }],
      [{ title: 'B', start: 0, end: 40 }]
    ])
  })

  it('puts chapter breaks in pauses, preferring the longer of two close pauses', () => {
    const marks = chaptersFromSilences(
      [
        { start: 100, end: 101 },
        { start: 330, end: 331 },
        { start: 360, end: 364 },
        { start: 700, end: 702 }
      ],
      1000,
      300
    )
    expect(marks.map((m) => m.start)).toEqual([0, 362, 701])
  })
})

describe.skipIf(!ffmpeg)('audio tools on real files', () => {
  let sequelize: Awaited<ReturnType<typeof freshDatabase>>
  let app: ReturnType<typeof createApp>
  let queue: JobQueue
  let auth: Record<string, string>
  let guest: Record<string, string>
  let folder = ''
  let holdingId = ''
  let libraryId = ''

  const files = async () => (await File.findAll({ where: { holdingId }, order: [['trackIndex', 'ASC']] })).map((f) => ({ name: path.basename(f.get('path') as string), duration: f.get('durationSec') as number, chapters: f.get('chapters') as { title: string }[] }))

  async function runJob(url: string, body: object = {}) {
    const res = await request(app).post(url).set(auth).send(body)
    expect(res.status, JSON.stringify(res.body)).toBe(202)
    await queue.drain()
    const job = await request(app).get(`/api/v2/audio-jobs/${res.body.id}`).set(auth)
    expect(job.body.error).toBeNull()
    expect(job.body.status).toBe('done')
    return job.body
  }

  beforeAll(async () => {
    sequelize = await freshDatabase()
    queue = new JobQueue({ pollMs: 50 })
    defineAudioJobs(queue, sequelize)
    app = createApp(sequelize, { queue })
    const root = tempDir('audio')
    folder = path.join(root, 'Some Book')
    spawnSync('mkdir', ['-p', folder])
    makeAudio(path.join(folder, '01.mp3'), [
      [4, 'tone'],
      [2, 'quiet'],
      [4, 'tone']
    ])
    makeAudio(path.join(folder, '02.mp3'), [[5, 'tone']])
    const lib = await Library.create({ name: 'Audio', type: 'audiobooks', folders: [root] })
    libraryId = lib.get('id') as string
    const w = (await addWork(sequelize, {
      title: 'Some Book',
      editions: [{ format: 'audiobook', holdings: [{ kind: 'local', libraryId, folder, files: ['01.mp3', '02.mp3'].map((n, i) => ({ path: path.join(folder, n), mime: 'audio/mpeg', trackIndex: i })) }] }]
    })) as Work
    const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: w.get('id') } }] })
    holdingId = h!.get('id') as string
    auth = (await userWithToken('editor', 'user')).auth
    guest = (await userWithToken('visitor', 'guest')).auth
  })
  afterAll(() => sequelize.close())

  it('finds copies whose lengths are unknown, then reads them', async () => {
    expect(await audioHoldingsToProbe(libraryId)).toEqual([holdingId])
    await runJob(`/api/v2/holdings/${holdingId}/probe`)
    const f = await files()
    expect(f[0].duration).toBeCloseTo(10, 0)
    expect(f[1].duration).toBeCloseTo(5, 0)
    expect(await audioHoldingsToProbe(libraryId)).toEqual([])
    const ch = await request(app).get(`/api/v2/holdings/${holdingId}/chapters`).set(auth).expect(200)
    expect(ch.body.lengthsKnown).toBe(true)
    expect(ch.body.chapters.map((c: { title: string }) => c.title)).toEqual(['01', '02'])
  })

  it('sends a clip as one sound file, across the files of a book', async () => {
    const clip = (q: string) =>
      request(app).get(`/api/v2/holdings/${holdingId}/clip?${q}`).set(auth).buffer(true).parse((r, done) => {
        const parts: Buffer[] = []
        r.on('data', (d: Buffer) => parts.push(d))
        r.on('end', () => done(null, Buffer.concat(parts)))
      })
    const res = await clip('from=8&to=13')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('audio/mpeg')
    const file = path.join(tempDir('clip'), 'clip.mp3')
    writeFileSync(file, res.body as Buffer)
    const { durationSec } = await probeAudio(file)
    expect(durationSec).toBeGreaterThan(4.8)
    expect(durationSec).toBeLessThan(5.3)
    expect((await clip('from=8&to=2')).status).toBe(400)
  })

  it('suggests chapters from pauses', async () => {
    const job = await runJob(`/api/v2/holdings/${holdingId}/chapters/detect`, { minChapterSec: 3 })
    // The pause in the first file, and the join between the files.
    expect(job.chapters.map((c: { start: number }) => Math.round(c.start))).toEqual([0, 5, 10])
  })

  it('lets members edit chapters; guests can only look', async () => {
    const chapters = [
      { title: 'Opening', start: 0 },
      { title: 'Middle', start: 5 },
      { title: 'Ending', start: 12 }
    ]
    await request(app).put(`/api/v2/holdings/${holdingId}/chapters`).set(guest).send({ chapters }).expect(403)
    const res = await request(app).put(`/api/v2/holdings/${holdingId}/chapters`).set(auth).send({ chapters }).expect(200)
    expect(res.body.chapters.map((c: { title: string }) => c.title)).toEqual(['Opening', 'Middle', 'Ending'])
    const f = await files()
    expect(f[0].chapters.map((c) => c.title)).toEqual(['Opening', 'Middle'])
    expect(f[1].chapters.map((c) => c.title)).toEqual(['Middle', 'Ending'])
  })

  it('makes a pause map for skip silence', async () => {
    expect((await request(app).get(`/api/v2/holdings/${holdingId}/silences`).set(guest)).body.ready).toBe(false)
    await runJob(`/api/v2/holdings/${holdingId}/silences`)
    const res = await request(app).get(`/api/v2/holdings/${holdingId}/silences`).set(guest).expect(200)
    expect(res.body.ready).toBe(true)
    expect(res.body.silences).toHaveLength(1)
    expect(res.body.silences[0].start).toBeCloseTo(4, 0)
    expect(res.body.silences[0].end).toBeCloseTo(6, 0)
  })

  it('merges the files into one M4B with the chapters, keeping the originals aside', async () => {
    await runJob(`/api/v2/holdings/${holdingId}/merge`)
    const f = await files()
    expect(f).toHaveLength(1)
    expect(f[0].name).toBe('Some Book.m4b')
    expect(f[0].duration).toBeCloseTo(15, 0)
    expect(f[0].chapters.map((c) => c.title)).toEqual(['Opening', 'Middle', 'Ending'])
    expect(existsSync(path.join(folder, '01.mp3'))).toBe(false)
    const [stamp] = readdirSync(path.join(folder, ORIGINALS_DIR))
    expect(readdirSync(path.join(folder, ORIGINALS_DIR, stamp)).sort()).toEqual(['01.mp3', '02.mp3', 'files.json'])
    // The pause map belongs to the old files.
    expect((await request(app).get(`/api/v2/holdings/${holdingId}/silences`).set(auth)).body.ready).toBe(false)
  })

  it('writes edited chapters into the file', async () => {
    await request(app)
      .put(`/api/v2/holdings/${holdingId}/chapters`)
      .set(auth)
      .send({ chapters: [{ title: 'First half', start: 0 }, { title: 'Second half', start: 7.5 }] })
      .expect(200)
    await runJob(`/api/v2/holdings/${holdingId}/chapters/write`, { keepOriginals: false })
    const [file] = await File.findAll({ where: { holdingId } })
    const embedded = await probeAudio(file.get('path') as string)
    expect(embedded.chapters.map((c) => c.title)).toEqual(['First half', 'Second half'])
    expect(embedded.chapters[1].start).toBeCloseTo(7.5, 1)
  })

  it('splits a one-file book by chapter without re-encoding', async () => {
    const job = await runJob(`/api/v2/holdings/${holdingId}/split`)
    expect(job.result.files).toBe(2)
    const f = await files()
    expect(f.map((x) => x.name)).toEqual(['01 - First half.m4a', '02 - Second half.m4a'])
    expect(f[0].duration).toBeCloseTo(7.5, 0)
    for (const x of f) expect(existsSync(path.join(folder, x.name))).toBe(true)
    expect(existsSync(path.join(folder, 'Some Book.m4b'))).toBe(false)
  })

  it('puts kept files back, and deletes them for good', async () => {
    const list = async () => (await request(app).get(`/api/v2/holdings/${holdingId}/originals`).set(auth).expect(200)).body.originals as { id: string; size: number; files: string[] }[]
    await request(app).get(`/api/v2/holdings/${holdingId}/originals`).set(guest).expect(403)
    const mp3s = (await list()).find((k) => k.files.length === 2)!
    expect(mp3s.files).toEqual(['01.mp3', '02.mp3'])
    expect(mp3s.size).toBeGreaterThan(0)
    await runJob(`/api/v2/holdings/${holdingId}/originals/${mp3s.id}/restore`)
    const f = await files()
    expect(f.map((x) => x.name)).toEqual(['01.mp3', '02.mp3'])
    expect(f[0].chapters.map((c) => c.title)).toEqual(['Opening', 'Middle'])
    // The files that were in use are kept in turn.
    const left = await list()
    expect(left.map((k) => k.id)).not.toContain(mp3s.id)
    expect(left[0].files).toEqual(['01 - First half.m4a', '02 - Second half.m4a'])
    for (const k of left) await request(app).delete(`/api/v2/holdings/${holdingId}/originals/${k.id}`).set(auth).expect(204)
    expect(await list()).toEqual([])
    expect(existsSync(path.join(folder, ORIGINALS_DIR))).toBe(false)
    await request(app).delete(`/api/v2/holdings/${holdingId}/originals/..%2F..`).set(auth).expect(400)
  })

  it('joins discs with files of the same name, keeping the sound, cover and credits', async () => {
    const dir = path.join(tempDir('discs'), 'Two Discs')
    const parts = ['CD 1/01.m4a', 'CD 2/01.m4a'].map((n) => path.join(dir, n))
    const picture = path.join(tempDir('picture'), 'cover.jpg')
    expect(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=1', '-frames:v', '1', picture]).status).toBe(0)
    for (const [i, p] of parts.entries()) {
      spawnSync('mkdir', ['-p', path.dirname(p)])
      const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${440 + i * 100}:duration=3`, '-i', picture, '-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v:0', 'attached_pic', '-c:a', 'aac', '-b:a', '64k', p])
      expect(r.status, String(r.stderr)).toBe(0)
    }
    const w = (await addWork(sequelize, {
      title: 'Two Discs',
      contributors: [{ name: 'Ann Author', role: 'author' }],
      editions: [{ format: 'audiobook', contributors: [{ name: 'Nora Narrator', role: 'narrator' }], holdings: [{ kind: 'local', libraryId, folder: dir, files: parts.map((p, i) => ({ path: p, mime: 'audio/mp4', trackIndex: i })) }] }]
    })) as Work
    const h = await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: w.get('id') } }] })
    const job = await runJob(`/api/v2/holdings/${h!.get('id')}/merge`)
    expect(job.result.reencoded).toBe(false)
    const out = path.join(dir, 'Two Discs.m4b')
    const look = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-show_chapters', '-of', 'json', out]).stdout.toString())
    expect(look.format.tags).toMatchObject({ title: 'Two Discs', artist: 'Ann Author', composer: 'Nora Narrator' })
    expect(look.streams.filter((s: { disposition: { attached_pic: number } }) => s.disposition.attached_pic === 1)).toHaveLength(1)
    expect(Number(look.format.duration)).toBeCloseTo(6, 0)
    expect(look.chapters).toHaveLength(2)
    expect(existsSync(path.join(dir, 'CD 1'))).toBe(false)
    const [set] = readdirSync(path.join(dir, ORIGINALS_DIR))
    for (const n of ['CD 1/01.m4a', 'CD 2/01.m4a']) expect(existsSync(path.join(dir, ORIGINALS_DIR, set, n))).toBe(true)
  })

  it('refuses tools that do not fit the copy', async () => {
    // Two files again, after the originals were put back.
    const merged = await request(app).post(`/api/v2/holdings/${holdingId}/chapters/write`).set(auth).send({})
    expect(merged.status).toBe(202)
    await queue.drain()
    const job = await request(app).get(`/api/v2/audio-jobs/${merged.body.id}`).set(auth)
    expect(job.body.status).toBe('failed')
    expect(job.body.error).toMatch(/one file/)
    await request(app).post(`/api/v2/holdings/${holdingId}/merge`).set(guest).send({}).expect(403)
  })
})

describe('clips', () => {
  const tracks = [
    { start: 0, duration: 60, file: { get: () => '/a/01.mp3' } },
    { start: 60, duration: 40, file: { get: () => '/a/02.mp3' } }
  ] as never
  it('cuts from the file the clip is in, and joins it when it runs into the next one', () => {
    const inside = clipArgs(tracks, 70, 85, '/tmp/x.mp3')
    expect(inside.join(' ')).toContain('-ss 10 -t 15 -i /a/02.mp3')
    expect(inside.join(' ')).not.toContain('01.mp3')
    const over = clipArgs(tracks, 50, 70, '/tmp/x.mp3').join(' ')
    expect(over).toContain('-ss 50 -t 10 -i /a/01.mp3 -ss 0 -t 10 -i /a/02.mp3')
    expect(over).toContain('concat=n=2:v=0:a=1')
  })
  it('refuses a clip that is backwards, outside the book or over five minutes', () => {
    expect(() => clipArgs(tracks, 20, 20, 'x')).toThrow('A clip ends after it starts')
    expect(() => clipArgs(tracks, 99.9, 400, 'x')).toThrow('A clip is five minutes at most')
    expect(() => clipArgs(tracks, 100, 120, 'x')).toThrow('That is after the end of the book')
    expect(() => clipArgs(tracks, NaN, 5, 'x')).toThrow('A clip ends after it starts')
  })
})
