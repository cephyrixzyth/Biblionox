import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, cpSync, rmSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { Op, type Sequelize } from 'sequelize'
import { pathHash } from '../library/paths.js'
import {
  Contributor,
  Edition,
  EditionContributor,
  File,
  FileBatch,
  FileOperation,
  Holding,
  InboxItem,
  Library,
  Series,
  Setting,
  Work,
  WorkContributor,
  WorkSeries
} from '../model/index.js'
import { DEFAULT_TEMPLATE, renderTemplate, templateProblems, type TemplateValues } from './template.js'

/** How many actions the undo log keeps. */
export const UNDO_DEPTH = 20

export interface PlannedMove {
  holdingId: string
  workId: string
  title: string
  fromFolder: string
  toFolder: string
  /** "folder" moves the whole folder with its sidecars; "files" moves only this holding's files. */
  mode: 'folder' | 'files'
  files: { fileId: string; from: string; to: string }[]
  conflict?: string
}

export interface RenamePlan {
  template: string
  moves: PlannedMove[]
  unchanged: number
  conflicts: number
}

export interface PlanScope {
  libraryId?: string
  workIds?: string[]
  template?: string
  /** Move only the holding's own files, never its whole folder (used for inbox files). */
  filesOnly?: boolean
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

const samePlace = (a: string, b: string) => {
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return false
  }
}

export function valuesFor(work: Work, edition: Edition): TemplateValues {
  const credits = ((work.get('credits') as WorkContributor[]) ?? []).slice().sort((a, b) => (a.get('position') as number) - (b.get('position') as number))
  const name = (c: WorkContributor | EditionContributor) => (c.get('contributor') as Contributor).get('name') as string
  const authors = credits.filter((c) => c.get('role') === 'author' || c.get('role') === 'writer').map(name)
  const narrators = ((edition.get('credits') as EditionContributor[]) ?? []).filter((c) => c.get('role') === 'narrator').map(name)
  const link = ((work.get('seriesLinks') as WorkSeries[]) ?? [])[0]
  const release = (edition.get('releaseDate') as string | null) ?? ''
  return {
    author: authors[0] ?? 'Unknown author',
    authors: authors.join(', ') || 'Unknown author',
    title: work.get('title') as string,
    subtitle: (work.get('subtitle') as string) ?? undefined,
    series: link ? ((link.get('series') as Series).get('name') as string) : undefined,
    position: (link?.get('position') as string) ?? undefined,
    year: /^\d{4}/.test(release) ? release.slice(0, 4) : undefined,
    narrator: narrators[0],
    isbn: (edition.get('isbn') as string) ?? undefined,
    format: edition.get('format') as string
  }
}

/** Works out where each book would go under a template, without touching anything. */
export async function planRename(scope: PlanScope): Promise<RenamePlan> {
  const template = scope.template?.trim() || DEFAULT_TEMPLATE
  const problems = templateProblems(template)
  if (problems.length) throw new Error(problems.join('; '))
  if (!scope.libraryId && !scope.workIds?.length) throw new Error('Choose a library or some books')

  const libraries = new Map<string, string[]>()
  for (const lib of await Library.findAll()) libraries.set(lib.get('id') as string, (lib.get('folders') as string[]) ?? [])

  const holdingWhere: Record<string, unknown> = { kind: 'local', folder: { [Op.ne]: null } }
  if (scope.libraryId) holdingWhere.libraryId = scope.libraryId
  const holdings = await Holding.findAll({
    where: holdingWhere,
    include: [
      { model: File, as: 'files' },
      {
        model: Edition,
        as: 'edition',
        required: true,
        where: scope.workIds?.length ? { workId: { [Op.in]: scope.workIds } } : undefined,
        include: [
          { model: EditionContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
          {
            model: Work,
            as: 'work',
            include: [
              { model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
              { model: WorkSeries, as: 'seriesLinks', include: [{ model: Series, as: 'series' }] }
            ]
          }
        ]
      }
    ]
  })

  // A folder shared with another holding (say, a comic series folder) is never moved whole.
  const allFolders = (await Holding.findAll({ attributes: ['id', 'folder'], where: { folder: { [Op.ne]: null } } })).map((h) => ({
    id: h.get('id') as string,
    folder: path.resolve(h.get('folder') as string)
  }))
  const folderCount = new Map<string, number>()
  for (const f of allFolders) folderCount.set(f.folder, (folderCount.get(f.folder) ?? 0) + 1)
  const sortedFolders = allFolders.map((f) => f.folder).sort()
  const hasNested = (folder: string) => {
    // Binary search for the first folder after this one; a nested folder sorts right after it.
    let lo = 0
    let hi = sortedFolders.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (sortedFolders[mid] <= folder) lo = mid + 1
      else hi = mid
    }
    return lo < sortedFolders.length && inside(sortedFolders[lo], folder)
  }

  const moves: PlannedMove[] = []
  let unchanged = 0
  const targets = new Map<string, PlannedMove>()
  for (const h of holdings) {
    const edition = h.get('edition') as Edition
    const work = edition.get('work') as Work
    const fromFolder = path.resolve(h.get('folder') as string)
    const roots = libraries.get(h.get('libraryId') as string) ?? []
    const root = roots.map((r) => path.resolve(r)).find((r) => inside(fromFolder, r)) ?? (roots[0] ? path.resolve(roots[0]) : null)
    const files = (h.get('files') as File[]) ?? []
    const move: PlannedMove = {
      holdingId: h.get('id') as string,
      workId: work.get('id') as string,
      title: work.get('title') as string,
      fromFolder,
      toFolder: fromFolder,
      mode: scope.filesOnly || (folderCount.get(fromFolder) ?? 0) > 1 || hasNested(fromFolder) ? 'files' : 'folder',
      files: []
    }
    if (!root) {
      move.conflict = 'The library has no folder to file this book under'
      moves.push(move)
      continue
    }
    move.toFolder = path.join(root, ...renderTemplate(template, valuesFor(work, edition)))
    if (move.toFolder === fromFolder) {
      unchanged++
      continue
    }
    for (const f of files) {
      const from = f.get('path') as string
      const rel = inside(path.resolve(from), fromFolder) ? path.relative(fromFolder, path.resolve(from)) : path.basename(from)
      move.files.push({ fileId: f.get('id') as string, from, to: path.join(move.toFolder, rel) })
    }
    if (move.mode === 'folder' && files.some((f) => !inside(path.resolve(f.get('path') as string), fromFolder))) move.mode = 'files'
    const clash = targets.get(move.toFolder)
    if (clash) move.conflict = `Same destination as "${clash.title}"`
    else if (inside(move.toFolder, fromFolder)) move.conflict = 'The destination is inside the current folder'
    else if (move.mode === 'folder' && existsSync(move.toFolder) && !samePlace(move.toFolder, fromFolder)) move.conflict = 'A folder already exists there'
    else if (move.mode === 'files') {
      const taken = move.files.find((f) => existsSync(f.to) && !samePlace(f.to, f.from))
      if (taken) move.conflict = `A file already exists at ${path.basename(taken.to)}`
    }
    targets.set(move.toFolder, move)
    moves.push(move)
  }
  return { template, moves, unchanged, conflicts: moves.filter((m) => m.conflict).length }
}

function moveOnDisk(from: string, to: string) {
  mkdirSync(path.dirname(to), { recursive: true })
  try {
    renameSync(from, to)
  } catch (err) {
    // Across drives a rename fails; copy then delete instead.
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    cpSync(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
    rmSync(from, { recursive: true, force: true })
  }
}

/** Removes folders left empty by a move, up to (not including) the stop folder. */
function pruneEmpty(dir: string, stop: string[]) {
  let current = dir
  while (!stop.some((s) => path.resolve(s) === current) && current !== path.dirname(current)) {
    try {
      if (readdirSync(current).length) return
      rmdirSync(current)
    } catch {
      return
    }
    current = path.dirname(current)
  }
}

interface DiskOp {
  seq: number
  holdingId: string
  fileId: string | null
  from: string
  to: string
  fromFolder: string
  toFolder: string
}

/** Folders a cleanup must never remove: library folders and the inbox. */
async function roots(): Promise<string[]> {
  const out = (await Library.findAll()).flatMap((l) => ((l.get('folders') as string[]) ?? []).map((f) => path.resolve(f)))
  const inbox = ((await Setting.findByPk('inbox.folder'))?.get('value') as string) || process.env.INBOX_DIR
  if (inbox) out.push(path.resolve(inbox))
  return out
}

/** Rewrites file paths and the holding folder after a move, in either direction. */
async function updateRecords(ops: DiskOp[], sequelize: Sequelize, reverse: boolean) {
  await sequelize.transaction(async (transaction) => {
    for (const op of ops) {
      const [from, to, folder] = reverse ? [op.to, op.from, op.fromFolder] : [op.from, op.to, op.toFolder]
      if (op.fileId) {
        await File.update({ path: to, pathHash: pathHash(to) }, { where: { id: op.fileId }, transaction })
      } else {
        const files = await File.findAll({ where: { holdingId: op.holdingId }, attributes: ['id', 'path'], transaction })
        for (const f of files) {
          const p = path.resolve(f.get('path') as string)
          if (!inside(p, from)) continue
          const next = path.join(to, path.relative(from, p))
          await File.update({ path: next, pathHash: pathHash(next) }, { where: { id: f.get('id') }, transaction })
        }
      }
      await Holding.update({ folder }, { where: { id: op.holdingId }, transaction })
    }
  })
}

/** Runs disk moves; if one fails, puts the earlier ones back and rethrows. */
function runMoves(ops: DiskOp[], reverse: boolean, stop: string[]) {
  const done: DiskOp[] = []
  try {
    for (const op of ops) {
      const [from, to] = reverse ? [op.to, op.from] : [op.from, op.to]
      moveOnDisk(from, to)
      done.push(op)
    }
  } catch (err) {
    for (const op of done.reverse()) {
      const [from, to] = reverse ? [op.to, op.from] : [op.from, op.to]
      try {
        moveOnDisk(to, from)
      } catch {
        // Best effort; the error below names the move that failed.
      }
    }
    throw err
  }
  for (const op of ops) pruneEmpty(path.dirname(reverse ? op.to : op.from), stop)
}

async function trimLog() {
  const old = await FileBatch.findAll({ order: [['createdAt', 'DESC']], offset: UNDO_DEPTH, attributes: ['id'] })
  if (old.length) {
    const ids = old.map((b) => b.get('id') as string)
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500)
      await FileOperation.destroy({ where: { batchId: { [Op.in]: chunk } } })
      await FileBatch.destroy({ where: { id: { [Op.in]: chunk } } })
    }
  }
}

export interface ApplyOptions {
  kind?: 'rename' | 'inbox'
  label?: string
  ref?: string
}

/**
 * Carries out a plan's moves (conflicts are skipped) and records them as one undoable action.
 * Disk moves happen first; if any fails, the ones before it are put back and nothing is recorded.
 */
export async function applyMoves(sequelize: Sequelize, moves: PlannedMove[], options: ApplyOptions = {}) {
  const ops: DiskOp[] = []
  for (const m of moves) {
    if (m.conflict || m.toFolder === m.fromFolder) continue
    if (m.mode === 'folder') {
      ops.push({ seq: ops.length, holdingId: m.holdingId, fileId: null, from: m.fromFolder, to: m.toFolder, fromFolder: m.fromFolder, toFolder: m.toFolder })
    } else {
      for (const f of m.files) {
        ops.push({ seq: ops.length, holdingId: m.holdingId, fileId: f.fileId, from: f.from, to: f.to, fromFolder: m.fromFolder, toFolder: m.toFolder })
      }
    }
  }
  if (!ops.length) return null
  const stop = await roots()
  runMoves(ops, false, stop)
  try {
    await updateRecords(ops, sequelize, false)
  } catch (err) {
    runMoves([...ops].reverse(), true, stop)
    throw err
  }
  const batch = await FileBatch.create({
    kind: options.kind ?? 'rename',
    label: options.label ?? `Renamed ${moves.length} book${moves.length === 1 ? '' : 's'}`,
    status: 'applied',
    ref: options.ref,
    count: new Set(ops.map((o) => o.holdingId)).size
  })
  const batchId = batch.get('id') as string
  for (let i = 0; i < ops.length; i += 500) {
    await FileOperation.bulkCreate(
      ops.slice(i, i + 500).map((o) => ({
        batchId,
        seq: o.seq,
        holdingId: o.holdingId,
        fileId: o.fileId,
        fromPath: o.from,
        toPath: o.to,
        fromFolder: o.fromFolder,
        toFolder: o.toFolder
      }))
    )
  }
  await trimLog()
  return batch
}

export async function undoHistory() {
  return FileBatch.findAll({ order: [['createdAt', 'DESC']], limit: UNDO_DEPTH })
}

/**
 * Undoes the most recent action that is still applied. Actions are undone newest first, so a
 * later rename can never be left pointing at files an earlier undo moved away.
 */
export async function undoLatest(sequelize: Sequelize, expectedBatchId?: string) {
  const batch = await FileBatch.findOne({ where: { status: 'applied' }, order: [['createdAt', 'DESC']] })
  if (!batch) throw new Error('Nothing to undo')
  if (expectedBatchId && batch.get('id') !== expectedBatchId) throw new Error('Only the most recent action can be undone; undo the newer ones first')
  const rows = await FileOperation.findAll({ where: { batchId: batch.get('id') }, order: [['seq', 'DESC']] })
  const ops: DiskOp[] = rows.map((r) => ({
    seq: r.get('seq') as number,
    holdingId: r.get('holdingId') as string,
    fileId: r.get('fileId') as string | null,
    from: r.get('fromPath') as string,
    to: r.get('toPath') as string,
    fromFolder: r.get('fromFolder') as string,
    toFolder: r.get('toFolder') as string
  }))
  const missing = ops.find((o) => !existsSync(o.to))
  if (missing) throw new Error(`Can't undo: ${path.basename(missing.to)} is no longer where it was moved to`)
  const occupied = ops.find((o) => existsSync(o.from))
  if (occupied) throw new Error(`Can't undo: something new is at ${path.basename(occupied.from)}`)
  const stop = await roots()
  runMoves(ops, true, stop)
  try {
    await updateRecords(ops, sequelize, true)
  } catch (err) {
    runMoves([...ops].reverse(), false, stop)
    throw err
  }
  if (batch.get('kind') === 'inbox' && batch.get('ref')) {
    // Undoing an inbox accept also takes the book back out of the library.
    const item = await InboxItem.findByPk(batch.get('ref') as string)
    const workId = item?.get('workId') as string | undefined
    if (item) await item.update({ status: 'new', workId: null })
    if (workId) await Work.destroy({ where: { id: workId } })
  }
  batch.set({ status: 'undone', undoneAt: new Date() })
  await batch.save()
  return batch
}

export const batchJson = (b: FileBatch) => ({
  id: b.get('id'),
  kind: b.get('kind'),
  label: b.get('label'),
  status: b.get('status'),
  count: b.get('count'),
  createdAt: b.get('createdAt'),
  undoneAt: b.get('undoneAt')
})
