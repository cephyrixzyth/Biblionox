import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Op } from 'sequelize'
import { tool } from '../acquisition/media.js'
import { UUID } from '../ids.js'
import { User, WorkMedia } from '../model/index.js'
import { dataDir } from '../noctiflux/config.js'
import { imageKind } from './covers.js'

/** The largest file taken in: some hours of speech. */
export const MOST_BYTES = 300 * 1024 ** 2
const MOST_PICTURE = 15 * 1024 ** 2
const MOST_EACH = 1000
const RATE = 96_000
const DAY = 86_400_000
/** A file's name here, as backups check it too. */
export const MEDIA_FILE = /^[0-9a-f-]{36}\.(?:mp3|jpg|png|webp)$/

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })
const tidy = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) || null : null)

/** They can't be made again, so they are kept beside the database and go into backups. MEDIA_DIR overrides. */
export const mediaDir = () => (process.env.MEDIA_DIR ? path.resolve(process.env.MEDIA_DIR) : path.join(dataDir(), 'media'))

/** Whether this server can take recordings; pictures always work. */
export const canRecord = () => !!tool('ffmpeg')

export interface Viewer {
  id: string
  admin: boolean
}
const json = (m: WorkMedia, viewer: Viewer, name?: string | null) => ({
  id: m.get('id') as string,
  kind: m.get('kind') as 'audio' | 'picture',
  title: (m.get('title') as string | null) ?? null,
  place: (m.get('place') as string | null) ?? null,
  shared: !!m.get('shared'),
  seconds: (m.get('seconds') as number | null) ?? null,
  size: m.get('size') as number,
  createdAt: m.get('createdAt') as Date,
  mine: m.get('userId') === viewer.id,
  by: name ?? null
})

/** Someone's own for a book, and what others chose to share, the oldest first so the parts of a reading are in order. */
export async function mediaOf(workId: string, viewer: Viewer) {
  const rows = await WorkMedia.findAll({ where: { workId, [Op.or]: [{ userId: viewer.id }, { shared: true }] }, order: [['createdAt', 'ASC'], ['id', 'ASC']] })
  const ids = [...new Set(rows.map((r) => r.get('userId') as string))]
  const names = new Map((ids.length ? await User.findAll({ where: { id: { [Op.in]: ids } } }) : []).map((u) => [u.get('id') as string, u.get('username') as string]))
  return rows.map((r) => json(r, viewer, names.get(r.get('userId') as string)))
}

/** What ffmpeg is told: one kind of file every browser and phone plays, and nothing about who or where it was made. */
export const soundArgs = (from: string, to: string) => [
  ...['-v', 'error', '-nostdin', '-y'],
  // Only sound files are read: a playlist sent in place of one could name other files on this server.
  ...['-protocol_whitelist', 'file', '-format_whitelist', 'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,ogg,mp3,wav,flac,aac'],
  ...['-i', from, '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1'],
  ...['-ac', '1', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', String(RATE), '-f', 'mp3', to]
]

async function toSound(from: string, to: string): Promise<number> {
  const ffmpeg = tool('ffmpeg')
  if (!ffmpeg) throw bad('ffmpeg is not installed on the server')
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpeg, soundArgs(from, to), { stdio: 'ignore', timeout: 15 * 60_000, killSignal: 'SIGKILL' })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(bad('That recording could not be read'))))
  })
  const { size } = await stat(to)
  // The same number of bits every second, so its length follows from its size.
  const seconds = Math.round((size * 8) / RATE)
  if (seconds < 1) throw bad('That recording is empty')
  return seconds
}

async function kindOfPicture(file: string) {
  const f = await open(file)
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(64), 0, 64, 0)
    return imageKind(buffer.subarray(0, bytesRead))
  } finally {
    await f.close()
  }
}

/** Takes in a recording or a picture for a book. */
export async function addMedia(viewer: Viewer, workId: string, body: Readable, about: Record<string, unknown>) {
  const picture = about.kind === 'picture'
  if (!picture && about.kind !== 'audio') throw bad('Send a recording or a picture')
  if (!picture && !canRecord()) throw bad('ffmpeg is not installed on the server')
  if ((await WorkMedia.count({ where: { userId: viewer.id } })) >= MOST_EACH) throw bad(`You can keep ${MOST_EACH} recordings and pictures`)
  const dir = mediaDir()
  await mkdir(dir, { recursive: true })
  const id = randomUUID()
  const [came, made] = [path.join(dir, `.${id}.in`), path.join(dir, `.${id}.out`)]
  try {
    const most = picture ? MOST_PICTURE : MOST_BYTES
    let size = 0
    const count = new Transform({
      transform(chunk: Buffer, _enc, next) {
        size += chunk.length
        next(size > most ? bad('That file is too big') : null, chunk)
      }
    })
    await pipeline(body, count, createWriteStream(came, { mode: 0o600 }))
    let seconds: number | null = null
    let ext: string
    if (picture) {
      const kind = await kindOfPicture(came)
      if (!kind) throw bad('The picture must be a JPEG, PNG or WebP')
      ext = kind
      await rename(came, made)
    } else {
      seconds = await toSound(came, made)
      ext = 'mp3'
    }
    const file = `${id}.${ext}`
    await rename(made, path.join(dir, file))
    try {
      const row = await WorkMedia.create({ id, userId: viewer.id, workId, kind: about.kind, title: tidy(about.title, 200), place: tidy(about.place, 100), shared: about.shared === true || about.shared === '1', file, seconds, size: (await stat(path.join(dir, file))).size })
      return json(row, viewer)
    } catch (err) {
      await rm(path.join(dir, file), { force: true })
      throw err
    }
  } finally {
    for (const f of [came, made]) await rm(f, { force: true }).catch(() => undefined)
  }
}

/** One this person may see, or null. Whether they may see the book is for the caller to ask. */
export async function findMedia(viewer: Viewer, id: string): Promise<WorkMedia | null> {
  const m = UUID.test(id) ? await WorkMedia.findByPk(id) : null
  return m && (m.get('userId') === viewer.id || m.get('shared')) ? m : null
}
export const mediaPath = (m: WorkMedia) => path.join(mediaDir(), path.basename(m.get('file') as string))

/** Only whoever made it changes it. */
export async function changeMedia(viewer: Viewer, id: string, input: Record<string, unknown>) {
  const m = await findMedia(viewer, id)
  if (!m || m.get('userId') !== viewer.id) return null
  const values: Record<string, unknown> = {}
  if ('title' in input) values.title = tidy(input.title, 200)
  if ('place' in input) values.place = tidy(input.place, 100)
  if (typeof input.shared === 'boolean') values.shared = input.shared
  return json(await m.update(values), viewer)
}

/** Whoever made it, or an admin for one that is shared. */
export async function removeMedia(viewer: Viewer, id: string): Promise<boolean> {
  const m = await findMedia(viewer, id)
  if (!m || (m.get('userId') !== viewer.id && !viewer.admin)) return false
  await m.destroy()
  await rm(mediaPath(m), { force: true }).catch(() => undefined)
  return true
}

/** Deletes the files whose book or person is gone. A day old at least, so one coming in now is left alone. */
export async function sweepMedia(now = Date.now()): Promise<number> {
  const dir = mediaDir()
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => MEDIA_FILE.test(n) || /^\.[0-9a-f-]{36}\.(?:in|out)$/.test(n))
  let gone = 0
  for (let i = 0; i < names.length; i += 500) {
    const some = names.slice(i, i + 500)
    const kept = new Set((await WorkMedia.findAll({ attributes: ['file'], where: { file: { [Op.in]: some } } })).map((r) => r.get('file') as string))
    for (const name of some) {
      if (kept.has(name)) continue
      const at = await stat(path.join(dir, name)).catch(() => null)
      if (!at || now - at.mtimeMs < DAY) continue
      await rm(path.join(dir, name), { force: true })
      gone++
    }
  }
  return gone
}
