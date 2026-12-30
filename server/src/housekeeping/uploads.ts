import { existsSync } from 'node:fs'
import { appendFile, lstat, mkdir, open, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import path from 'node:path'
import { Op } from 'sequelize'
import { UUID } from '../ids.js'
import { inTurn } from '../jobs/turns.js'
import { hiddenName } from '../library/library-types.js'
import { AUDIO_EXT, COMIC_EXT, EBOOK_EXT, extensionOf, formatOfFile } from '../library/media-types.js'
import { pathHash } from '../library/paths.js'
import { File, InboxItem, Setting, Upload, type User } from '../model/index.js'
import { inboxFolder } from './inbox.js'

// Books added from the browser. Big files come in parts: each part is added to the end of a file
// in a hidden folder of the inbox, so a broken connection goes on from what already arrived. Only
// when a book is whole does it move to where the inbox looks, under a name nothing else has.

const SETTING = 'uploads'
/** Inside the inbox, so the last step is a move on one disk. Scans skip folders that start with a dot. */
const HOLDING = '.biblionox-uploads'
/** The size the browser is asked to send; a smaller one is fine too. */
export const PART_SIZE = 8 * 1024 ** 2
export const PART_LIMIT = 16 * 1024 ** 2
const KEEP_UNFINISHED_DAYS = 7
/** Files one person can have on the way at once. */
const MOST_UNFINISHED = 1000
/** Room left on the disk for everything else. */
const SPARE = 1024 ** 3

export interface UploadSettings {
  /** Whether members may add books too; admins always can. */
  members: boolean
  /** The biggest file taken, in MB. */
  maxSizeMb: number
}
const DEFAULTS: UploadSettings = { members: false, maxSizeMb: 4096 }

const problem = (message: string, status = 400) => Object.assign(new Error(message), { status })

export async function uploadSettings(): Promise<UploadSettings> {
  const row = await Setting.findByPk(SETTING)
  try {
    return { ...DEFAULTS, ...(JSON.parse((row?.get('value') as string) || '{}') as Partial<UploadSettings>) }
  } catch {
    return DEFAULTS
  }
}

export async function saveUploadSettings(input: { members?: unknown; maxSizeMb?: unknown }): Promise<UploadSettings> {
  const next = await uploadSettings()
  if (input.members !== undefined) {
    if (typeof input.members !== 'boolean') throw problem('members must be true or false')
    next.members = input.members
  }
  if (input.maxSizeMb !== undefined) {
    const n = Number(input.maxSizeMb)
    if (!Number.isInteger(n) || n < 1 || n > 102_400) throw problem('The biggest file must be from 1 to 102400 MB')
    next.maxSizeMb = n
  }
  await Setting.upsert({ key: SETTING, value: JSON.stringify(next) })
  return next
}

export const acceptedTypes = () => [...EBOOK_EXT, ...COMIC_EXT, ...AUDIO_EXT].map((e) => `.${e}`)

/** Whether this person may add books. Requesters, guests and anyone in kids mode never do. */
export async function mayUpload(user: User): Promise<boolean> {
  if (user.get('kidsMode')) return false
  if (user.get('role') === 'admin') return true
  return user.get('role') === 'user' && (await uploadSettings()).members
}

/**
 * One file or folder name, safe on any disk. A name that tries to be a path is refused, not
 * repaired; characters some disks can't store are replaced.
 */
export function safeName(input: unknown, isFolder: boolean): string {
  const raw = typeof input === 'string' ? input.normalize('NFC') : ''
  if (/[/\\\0]/.test(raw) || /^\.{1,2}$/.test(raw.trim())) throw problem('That name is not allowed')
  const name = raw
    .replace(/[\p{Cc}<>:"|?*]/gu, '_')
    .trim()
    .replace(/[. ]+$/, '')
  if (!name || name.startsWith('.') || hiddenName(name, isFolder)) throw problem('That name is not allowed')
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) throw problem('That name is not allowed')
  if (Buffer.byteLength(name) > 200) throw problem('That name is too long')
  return name
}

async function inboxRoot(): Promise<string> {
  const folder = await inboxFolder()
  if (!folder) throw problem('No inbox folder is set. An admin can set one under Admin, Server', 409)
  // The path as it was set, not where a link leads: the inbox remembers files by it.
  const root = path.resolve(folder)
  if (!(await stat(root).catch(() => null))?.isDirectory()) throw problem("The inbox folder can't be found. An admin can check it under Server check", 409)
  return root
}

/** The hidden folder parts are kept in. Refused when someone put a link to elsewhere in its place. */
async function holding(root: string): Promise<string> {
  const dir = path.join(root, HOLDING)
  await mkdir(dir, { recursive: true })
  if (!(await lstat(dir)).isDirectory()) throw problem('The upload folder in the inbox is not a folder', 409)
  return dir
}

// The name on disk is the row's own id, never anything the browser sent.
const partPath = (dir: string, id: string) => path.join(dir, `${id}.part`)

async function received(dir: string, id: string): Promise<number> {
  return (await stat(partPath(dir, id)).catch(() => null))?.size ?? 0
}

const uploadJson = (u: Upload, got: number) => ({ id: u.get('id'), name: u.get('name'), folder: u.get('folder') ?? null, size: Number(u.get('size')), modified: Number(u.get('modified')), received: got })

/** Says what is coming, or finds the same file half-way in. */
export async function startUpload(userId: string, input: { name?: unknown; folder?: unknown; size?: unknown; modified?: unknown }) {
  const name = safeName(input.name, false)
  const folder = input.folder === undefined || input.folder === null || input.folder === '' ? null : safeName(input.folder, true)
  if (!formatOfFile(name)) throw problem(`"${name}" is not a kind of book file Biblionox knows`)
  const size = Number(input.size)
  const modified = Number(input.modified ?? 0)
  if (!Number.isSafeInteger(size) || size < 1) throw problem('This file is empty')
  if (!Number.isSafeInteger(modified)) throw problem('modified must be a whole number')
  const { maxSizeMb } = await uploadSettings()
  if (size > maxSizeMb * 1024 ** 2) throw problem(`This file is too big. The biggest allowed here is ${maxSizeMb} MB`, 413)
  const dir = await holding(await inboxRoot())
  return inTurn(`uploads:${userId}`, async () => {
    const same = await Upload.findOne({ where: { userId, name, folder, size, modified, doneAt: null } })
    if (same) return uploadJson(same, await received(dir, same.get('id') as string))
    if ((await Upload.count({ where: { userId, doneAt: null } })) >= MOST_UNFINISHED) throw problem('Too many files on the way. Finish or cancel some first')
    const disk = await statfs(dir).catch(() => null)
    if (disk && disk.bavail * disk.bsize < size + SPARE) throw problem('There is not enough room on the disk for this file', 507)
    return uploadJson(await Upload.create({ userId, name, folder, size, modified }), 0)
  })
}

async function ownUpload(userId: string, id: string): Promise<Upload> {
  const row = UUID.test(id) ? await Upload.findOne({ where: { id, userId } }) : null
  if (!row) throw problem('Upload not found', 404)
  return row
}

/** Adds the next part. One that doesn't start where the last ended is refused, with where to go on from. */
export async function addPart(userId: string, id: string, offset: number, data: Buffer) {
  return inTurn(`upload:${id}`, async () => {
    const row = await ownUpload(userId, id)
    const dir = await holding(await inboxRoot())
    const at = await received(dir, id)
    const size = Number(row.get('size'))
    if (row.get('doneAt') || offset !== at) return { ok: false, received: row.get('doneAt') ? size : at }
    if (at + data.length > size) throw problem('That is more than the file was said to hold')
    await appendFile(partPath(dir, id), data)
    await Upload.update({ updatedAt: new Date() }, { where: { id } })
    return { ok: true, received: at + data.length }
  })
}

/** Refuses a file whose first bytes say it is something else, such as a program or a web page named .epub. */
async function checkContents(file: string, name: string) {
  const handle = await open(file, 'r')
  const head = Buffer.alloc(1024)
  try {
    await handle.read(head, 0, head.length, 0)
  } finally {
    await handle.close()
  }
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b)
  const zip = starts(0x50, 0x4b)
  const archive = zip || starts(0x52, 0x61, 0x72, 0x21) || starts(0x37, 0x7a, 0xbc, 0xaf) || head.toString('latin1', 257, 262) === 'ustar'
  const ext = extensionOf(name)
  const fits =
    ext === 'epub' || ext === 'kepub'
      ? zip
      : COMIC_EXT.includes(ext)
        ? archive // Comics often carry the wrong one of these endings; the readers cope with that.
        : ext === 'pdf'
          ? head.includes('%PDF')
          : ext === 'docx' || ext === 'odt'
            ? zip
            : ext === 'rtf'
              ? head.toString('latin1', 0, 5) === '{\\rtf'
              : !(starts(0x4d, 0x5a) || starts(0x7f, 0x45, 0x4c, 0x46) || starts(0x23, 0x21))
  if (!fits) throw problem(`"${name}" says it is ${ext.toUpperCase()}, but what is in it is something else`)
}

/** Name, then "Name (2)", "Name (3)": the first the disk, the inbox and the library don't know. */
async function* freeNames(root: string, name: string, isFolder: boolean) {
  const ext = isFolder ? '' : path.extname(name)
  const base = ext ? name.slice(0, -ext.length) : name
  for (let n = 1; n < 1000; n++) {
    const target = path.join(root, n === 1 ? name : `${base} (${n})${ext}`)
    if (path.dirname(target) !== root) throw problem('That name is not allowed')
    if (existsSync(target)) continue
    // The inbox passes over a path it has seen before, even when that file has long been filed.
    const hash = pathHash(target)
    if ((await InboxItem.count({ where: { pathHash: hash } })) || (await File.count({ where: { pathHash: hash } }))) continue
    yield target
  }
}

/** Moves a file to a free name. Taking the name first ("wx") means nothing that appears meanwhile is written over. */
async function placeFile(from: string, root: string, name: string): Promise<string> {
  for await (const target of freeNames(root, name, false)) {
    try {
      await (await open(target, 'wx')).close()
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw err
    }
    try {
      await rename(from, target)
    } catch (err) {
      await rm(target, { force: true })
      throw err
    }
    return target
  }
  throw problem('No free name was found for this file')
}

/**
 * Puts whole files into the inbox: files of one folder (the tracks of an audiobook) together, in
 * one move, so the inbox never sees half a book. Asked twice, it answers the same.
 */
export async function finishUploads(userId: string, ids: string[]): Promise<{ added: string[] }> {
  if (!ids.length || ids.length > MOST_UNFINISHED) throw problem('Say which uploads to finish')
  return inTurn(`uploads:${userId}`, async () => {
    const root = await inboxRoot()
    const dir = await holding(root)
    const rows = await Promise.all([...new Set(ids)].map((id) => ownUpload(userId, id)))
    const open = rows.filter((r) => !r.get('doneAt'))
    if (!open.length) return { added: [] }
    const folder = open[0].get('folder') as string | null
    if (rows.some((r) => ((r.get('folder') as string | null) ?? null) !== (folder ?? null))) throw problem('Finish one folder at a time')
    for (const r of open) {
      const id = r.get('id') as string
      if ((await received(dir, id)) !== Number(r.get('size'))) throw problem(`"${r.get('name')}" has not arrived in full`, 409)
      try {
        await checkContents(partPath(dir, id), r.get('name') as string)
      } catch (err) {
        // It will never be taken, so it isn't kept.
        await cancelRow(dir, r)
        throw err
      }
    }
    const done = (r: Upload) => Upload.update({ doneAt: new Date() }, { where: { id: r.get('id') } })
    if (!folder) {
      const added: string[] = []
      for (const r of open) {
        added.push(path.basename(await placeFile(partPath(dir, r.get('id') as string), root, r.get('name') as string)))
        await done(r)
      }
      return { added }
    }
    const names = open.map((r) => (r.get('name') as string).toLowerCase())
    if (new Set(names).size !== names.length) throw problem('Two files in this folder have the same name')
    const staged = path.join(dir, `${open[0].get('id')}.folder`)
    await mkdir(staged, { recursive: true })
    const moved: [string, string][] = []
    try {
      for (const r of open) {
        const pair: [string, string] = [partPath(dir, r.get('id') as string), path.join(staged, r.get('name') as string)]
        await rename(pair[0], pair[1])
        moved.push(pair)
      }
      for await (const target of freeNames(root, folder, true)) {
        await rename(staged, target)
        for (const r of open) await done(r)
        return { added: [path.basename(target)] }
      }
      throw problem('No free name was found for this folder')
    } catch (err) {
      // Back to parts, so it can be tried again without sending everything once more.
      if (existsSync(staged)) {
        for (const [part, inFolder] of moved) await rename(inFolder, part).catch(() => undefined)
        await rm(staged, { recursive: true, force: true })
      }
      throw err
    }
  })
}

async function cancelRow(dir: string, row: Upload) {
  await rm(partPath(dir, row.get('id') as string), { force: true })
  await row.destroy()
}

export async function cancelUpload(userId: string, id: string) {
  await inTurn(`upload:${id}`, async () => {
    const row = await ownUpload(userId, id)
    if (row.get('doneAt')) throw problem('That file is in the inbox already', 409)
    await cancelRow(await holding(await inboxRoot()), row)
  })
}

export async function unfinishedUploads(userId: string) {
  const rows = await Upload.findAll({ where: { userId, doneAt: null }, order: [['createdAt', 'ASC']], limit: MOST_UNFINISHED })
  if (!rows.length) return []
  const dir = await holding(await inboxRoot())
  return Promise.all(rows.map(async (r) => uploadJson(r, await received(dir, r.get('id') as string))))
}

/** Clears uploads nobody went on with, and parts whose account is gone. */
export async function tidyUploads(now = Date.now()) {
  const before = new Date(now - KEEP_UNFINISHED_DAYS * 86_400_000)
  await Upload.destroy({ where: { updatedAt: { [Op.lt]: before } } })
  const folder = await inboxFolder()
  if (!folder) return
  const dir = path.join(folder, HOLDING)
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const id = /^([0-9a-f-]{36})\.part$/i.exec(name)?.[1]
    if (!id || (await Upload.count({ where: { id } }))) continue
    const file = path.join(dir, name)
    // Old ones only: another server sharing this inbox could be in the middle of one.
    const info = await stat(file).catch(() => null)
    if (info && info.mtimeMs < before.getTime()) await rm(file, { force: true })
  }
}
