import { createHash } from 'node:crypto'
import { open, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { Op, type Sequelize } from 'sequelize'
import { record } from '../activity/log.js'
import type { Group } from '../housekeeping/inbox.js'
import { File, Holding, Library } from '../model/index.js'
import { pathHash } from './paths.js'

// Files that were moved or renamed outside the app. Without this, a scan would add such a file as
// a new book and leave everyone's place and highlights with the old one, whose file is gone.

const END = 64 * 1024

/** How many files already in the library get their fingerprint in one scan; the rest wait for the next. */
export const FINGERPRINTS_PER_SCAN = 2000

/** A size and change time to the millisecond, as every database keeps it. */
export const changeTime = (mtimeMs: number) => new Date(Math.floor(mtimeMs))

export interface Fingerprint {
  fingerprint: string
  fingerprintMtime: Date
  size: number
}

/** A file's size with a hash of its first and last 64 KiB: enough to know it again, and quick on a slow disk. */
export async function fingerprintOf(file: string): Promise<Fingerprint | null> {
  let handle
  try {
    handle = await open(file, 'r')
    const st = await handle.stat()
    // An empty file says nothing about which book it is.
    if (!st.isFile() || !st.size) return null
    const hash = createHash('sha256')
    const ends = st.size <= END * 2 ? [[0, st.size]] : [[0, END], [st.size - END, END]]
    for (const [at, length] of ends) {
      const buffer = Buffer.alloc(length)
      let got = 0
      while (got < length) {
        const { bytesRead } = await handle.read(buffer, got, length - got, at + got)
        // Cut short while it was being read.
        if (!bytesRead) return null
        got += bytesRead
      }
      hash.update(buffer)
    }
    return { fingerprint: `${st.size}-${hash.digest('hex').slice(0, 40)}`, fingerprintMtime: changeTime(st.mtimeMs), size: st.size }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** Runs a few at a time: one after another is slow over a network, all at once swamps the disk. */
export async function fewAtATime<T, R>(items: T[], fn: (item: T) => Promise<R>, signal?: AbortSignal, width = 16): Promise<R[]> {
  const out: R[] = []
  for (let at = 0; at < items.length && !signal?.aborted; at += width) out.push(...(await Promise.all(items.slice(at, at + width).map(fn))))
  return out
}

/** Gone for certain. A file that can't be looked at for another reason (no permission, a drive that doesn't answer) is not. */
const isGone = (file: string) =>
  stat(file).then(
    () => false,
    (err: NodeJS.ErrnoException) => err.code === 'ENOENT' || err.code === 'ENOTDIR'
  )

const under = (file: string, folder: string) => file.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep)

interface Candidate {
  id: string
  holdingId: string
  path: string
  libraryId: string | null
}

/**
 * Whether the drive a gone file was on may simply not be there now: its library folder is missing
 * or empty, or everything the library lists there (or in the same top folder, which may be a drive
 * of its own) went at once and less than half of it has turned up again.
 */
class Mounts {
  private roots: string[] | null = null
  private listed = new Map<string, { path: string; fingerprint: string | null }[]>()
  private answers = new Map<string, boolean>()

  constructor(private readonly found: Set<string>, private readonly libraryId: string) {}

  async away(c: Candidate): Promise<boolean> {
    this.roots ??= (await Library.findAll({ attributes: ['folders'] })).flatMap((l) => ((l.get('folders') as string[] | null) ?? []).map((f) => path.resolve(f)))
    const file = path.resolve(c.path)
    const root = this.roots.filter((r) => under(file, r)).sort((a, b) => b.length - a.length)[0]
    // The library was pointed at another folder: its files are looked for there. Any other file
    // outside the library folders may be on a drive nothing here knows about.
    if (!root) return c.libraryId !== this.libraryId
    const [top, ...rest] = path.relative(root, file).split(path.sep)
    return (await this.ask(root, () => this.rootAway(root, c.libraryId))) || (rest.length > 0 && (await this.ask(path.join(root, top), () => this.vanished(path.join(root, top), c.libraryId))))
  }

  private async ask(key: string, fn: () => Promise<boolean>) {
    if (!this.answers.has(key)) this.answers.set(key, await fn())
    return this.answers.get(key)!
  }

  private async rootAway(root: string, libraryId: string | null) {
    const entries = await readdir(root).catch(() => [])
    return !entries.length || this.vanished(root, libraryId)
  }

  private async vanished(folder: string, libraryId: string | null) {
    const key = libraryId ?? ''
    if (!this.listed.has(key)) {
      const rows = await File.findAll({ attributes: ['path', 'fingerprint'], include: [{ model: Holding, as: 'holding', attributes: [], where: { libraryId } }], raw: true })
      this.listed.set(key, (rows as unknown as { path: string; fingerprint: string | null }[]).map((f) => ({ path: path.resolve(f.path), fingerprint: f.fingerprint })))
    }
    const here = this.listed.get(key)!.filter((f) => under(f.path, folder))
    for (let at = 0; at < here.length; at += 32) {
      const gone = await Promise.all(here.slice(at, at + 32).map((f) => isGone(f.path)))
      if (gone.includes(false)) return false
    }
    // Files not fingerprinted yet can't be found again, so they say nothing either way.
    const known = here.filter((f) => f.fingerprint)
    return known.filter((f) => this.found.has(f.fingerprint!)).length * 2 < known.length
  }
}

export interface MoveOptions {
  signal?: AbortSignal
  /** Asked before a file is followed; false adds it as a new book instead. */
  accept?: (group: Group, holdingId: string) => Promise<boolean>
}

/**
 * Looks at the files of a scan the library doesn't list yet, and gives those that are a listed
 * file under a new name or in a new folder back to their book. Only when it is certain: one new
 * file and one gone file with the same fingerprint, and no sign of a drive that is just not
 * mounted. Returns how many files were followed, and the fingerprints taken along the way.
 */
export async function followMovedFiles(sequelize: Sequelize, libraryId: string, groups: Group[], options: MoveOptions = {}): Promise<{ moved: number; prints: Map<string, Fingerprint> }> {
  const { signal } = options
  const prints = new Map<string, Fingerprint>()
  const all = groups.flatMap((group) => group.files.map((file) => ({ file, group, hash: pathHash(file) })))
  const listed = new Set<string>()
  for (let at = 0; at < all.length; at += 500) {
    for (const f of await File.findAll({ attributes: ['pathHash'], where: { pathHash: { [Op.in]: all.slice(at, at + 500).map((f) => f.hash) } }, raw: true })) listed.add((f as unknown as { pathHash: string }).pathHash)
  }
  const fresh = all.filter((f) => !listed.has(f.hash))
  const byPrint = new Map<string, (typeof fresh)[number][]>()
  await fewAtATime(
    fresh,
    async (f) => {
      const p = await fingerprintOf(f.file)
      if (!p) return
      prints.set(f.file, p)
      byPrint.set(p.fingerprint, [...(byPrint.get(p.fingerprint) ?? []), f])
    },
    signal
  )
  if (signal?.aborted) return { moved: 0, prints }

  const candidates = new Map<string, Candidate[]>()
  const wanted = [...byPrint.keys()]
  for (let at = 0; at < wanted.length; at += 500) {
    const rows = (await File.findAll({
      attributes: ['id', 'holdingId', 'path', 'fingerprint', [sequelize.col('holding.libraryId'), 'libraryId']],
      where: { fingerprint: { [Op.in]: wanted.slice(at, at + 500) } },
      include: [{ model: Holding, as: 'holding', attributes: [], required: true, where: { kind: 'local' } }],
      raw: true
    })) as unknown as (Candidate & { fingerprint: string })[]
    for (const r of rows) if (await isGone(r.path)) candidates.set(r.fingerprint, [...(candidates.get(r.fingerprint) ?? []), r])
  }

  const mounts = new Mounts(new Set(candidates.keys()), libraryId)
  const moves = new Map<Group, { from: Candidate; to: string; print: Fingerprint }[]>()
  for (const [print, gone] of candidates) {
    const now = byPrint.get(print)!
    if (gone.length !== 1 || now.length !== 1) continue
    const { group, file } = now[0]
    if (await mounts.away(gone[0])) continue
    if (options.accept && !(await options.accept(group, gone[0].holdingId))) continue
    moves.set(group, [...(moves.get(group) ?? []), { from: gone[0], to: file, print: prints.get(file)! }])
  }

  let moved = 0
  const lines: string[] = []
  for (const [group, files] of moves) {
    if (signal?.aborted) break
    await repoint(sequelize, libraryId, group, files)
    moved += files.length
    for (const f of files) lines.push(`${path.basename(f.from.path)} → ${path.basename(f.to)}`)
  }
  // One line however much was moved: reorganising a big library isn't thousands of separate changes.
  if (moved) await record('Scan followed moved files', { summary: `${lines.slice(0, 20).join('\n')}${lines.length > 20 ? `\n+${lines.length - 20}` : ''}` })
  return { moved, prints }
}

async function repoint(sequelize: Sequelize, libraryId: string, group: Group, files: { from: Candidate; to: string; print: Fingerprint }[]) {
  const ownFolder = group.path !== group.files[0]
  const folder = ownFolder ? group.path : path.dirname(group.path)
  const moving = new Set(files.map((f) => f.from.id))
  // The book's folder follows once none of its files are left where it was.
  const follows: string[] = []
  for (const holdingId of new Set(files.map((f) => f.from.holdingId))) {
    const rest = (await File.findAll({ attributes: ['id', 'path'], where: { holdingId } })).filter((f) => !moving.has(f.get('id') as string))
    const left = await fewAtATime(rest, async (f) => !under(path.resolve(f.get('path') as string), folder) && !(await isGone(f.get('path') as string)))
    if (!left.includes(true)) follows.push(holdingId)
  }
  await sequelize.transaction(async (transaction) => {
    for (const f of files) await File.update({ path: f.to, pathHash: pathHash(f.to), ...f.print }, { where: { id: f.from.id }, transaction })
    if (follows.length) await Holding.update({ folder, libraryId }, { where: { id: { [Op.in]: follows } }, transaction })
  })
}

/**
 * Checks which of a library's listed files are on disk, and on the way takes the fingerprint of
 * those that have none or were changed since. Only so many each time, so the first scan of a big
 * library after an update doesn't read every file in it.
 */
export async function checkListedFiles(libraryId: string, folders: string[], signal?: AbortSignal, most = FINGERPRINTS_PER_SCAN): Promise<{ missing: number }> {
  const files = (await File.findAll({
    attributes: ['id', 'path', 'fingerprintMtime'],
    include: [{ model: Holding, as: 'holding', attributes: [], where: { libraryId } }],
    raw: true
  })) as unknown as { id: string; path: string; fingerprintMtime: Date | string | null }[]
  let missing = 0
  let left = most
  await fewAtATime(
    files.filter((f) => folders.some((m) => under(path.resolve(f.path), m))),
    async (f) => {
      const st = await stat(f.path).catch(() => null)
      if (!st) return void missing++
      if (!st.size || (f.fingerprintMtime && new Date(f.fingerprintMtime).getTime() === changeTime(st.mtimeMs).getTime()) || left <= 0) return
      left--
      const p = await fingerprintOf(f.path)
      if (p) await File.update({ fingerprint: p.fingerprint, fingerprintMtime: p.fingerprintMtime }, { where: { id: f.id }, silent: true })
    },
    signal,
    32
  )
  return { missing }
}
