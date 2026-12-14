import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Sequelize, Transaction } from 'sequelize'
import { addWork, type FileInput, type WorkInput } from '../library/catalog.js'
import { pathHash } from '../library/paths.js'
import { recordProgress, type ProgressInput } from '../library/progress.js'
import { accessFor, holdingAllowed, type Access } from '../auth/access.js'
import { File, ImportMap, Library, User, Work } from '../model/index.js'

const SOURCE = 'audiobookshelf'
const AUDIO = new Set(['.mp3', '.m4b', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.wav', '.aiff', '.wma'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
type Row = Record<string, unknown>
type Status = 'ready' | 'already-imported' | 'unmapped-library' | 'unavailable-file' | 'file-conflict' | 'unsupported'

interface PreparedBook {
  id: string
  title: string
  status: Status
  notes: string[]
  targetLibraryId?: string
  revisions?: string[]
  input?: WorkInput
  holdingId?: string
  mappedProgress?: ProgressInput[]
}

function object(value: unknown, label: string): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`)
  return value as Row
}

function list(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${label} must be a list of at most ${max} entries`)
  return value
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) return undefined
  return value.trim()
}

function required(value: unknown, label: string, max = 255): string {
  const result = text(value, max)
  if (!result) throw new Error(`${label} is missing or too long`)
  return result
}

function unique(keys: string[], label: string) {
  if (keys.length !== new Set(keys).size) throw new Error(`Duplicate ${label}`)
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function contains(relative: string) {
  return relative !== '..' && !/^\.\.[\\/]/.test(relative) && !path.isAbsolute(relative)
}

function sourceSegments(root: string, file: string): string[] | undefined {
  const a = root.replaceAll('\\', '/').replace(/\/+$/, '')
  const b = file.replaceAll('\\', '/')
  const windows = /^[A-Za-z]:\//.test(root.replaceAll('\\', '/')) || a.startsWith('//')
  const clean = (windows ? b.toLowerCase() : b).startsWith(`${windows ? a.toLowerCase() : a}/`)
  if ((!windows && !root.startsWith('/')) || !clean) return
  const pieces = b.slice(a.length + 1).split('/')
  if (pieces.some((p) => !p || p === '.' || p === '..' || p.includes(':'))) return
  return pieces
}

function contributors(value: unknown, role: 'author' | 'narrator') {
  const names = Array.isArray(value) ? value.map((entry) => text(typeof entry === 'string' ? entry : object(entry, role).name, 255)).filter((name): name is string => Boolean(name)) : []
  return [...new Set(names)].map((name) => ({ name, role }))
}

function chaptersByTrack(value: unknown, files: FileInput[]): void {
  if (value === undefined || value === null) return
  const chapters = list(value, 'Chapters', 5000).map((value) => object(value, 'Chapter'))
  if (chapters.length && files.some((file) => !file.durationSec)) throw new Error('All track durations are needed to map chapters')
  let offset = 0
  for (const file of files) {
    const endOffset = offset + (file.durationSec ?? 0)
    file.chapters = chapters.flatMap((chapter) => {
      const start = num(chapter.start)
      const end = num(chapter.end)
      const title = required(chapter.title, 'Chapter title')
      if (start === undefined || end === undefined || start >= end) throw new Error('Invalid chapter timing')
      if (end <= offset || start >= endOffset) return []
      return [{ title, start: Math.max(start, offset) - offset, end: Math.min(end, endOffset) - offset }]
    })
    offset = endOffset
  }
}

async function prepare(raw: unknown, transaction?: Transaction) {
  const request = object(raw, 'Migration')
  const source = object(request.snapshot, 'Snapshot')
  if (source.version !== 1) throw new Error('Expected Audiobookshelf snapshot version 1')
  const instance = required(source.instance, 'Source instance')
  const sourceVersion = required(source.sourceVersion, 'Audiobookshelf version', 100)
  const items = list(source.items, 'Items', 1000).map((value) => object(value, 'Item'))
  const sourceUsers = list(source.users ?? [], 'Users', 100).map((value) => object(value, 'User'))
  unique(items.map((item) => required(item.id, 'Item ID')), 'item IDs')
  unique(sourceUsers.map((user) => required(user.id, 'User ID')), 'user IDs')

  const roots = new Map<string, { source: string; target: string; libraryId: string }[]>()
  for (const value of list(request.libraries, 'Library mappings', 100)) {
    const mapping = object(value, 'Library mapping')
    const id = required(mapping.sourceLibraryId, 'Source library ID')
    const sourceRoot = required(mapping.sourceRoot, 'Source folder', 2048)
    const targetRoot = required(mapping.targetRoot, 'Target folder', 2048)
    const libraryId = required(mapping.targetLibraryId, 'Target library ID')
    if (!UUID.test(libraryId) || !path.isAbsolute(targetRoot)) throw new Error('Map to an existing target library and an absolute target path')
    const library = await Library.findByPk(libraryId, { transaction })
    if (!library || !['books', 'audiobooks'].includes(String(library.get('type')))) throw new Error('Target must be a book or audiobook library')
    const target = await realpath(targetRoot)
    const folders = await Promise.all(((library.get('folders') as string[] | null) ?? []).map((dir) => realpath(dir).catch(() => undefined)))
    if (!folders.some((folder) => folder && contains(path.relative(folder, target)))) throw new Error('Target folder is outside the mapped library')
    const existing = roots.get(id) ?? []
    if (existing.some((root) => root.source === sourceRoot)) throw new Error('Duplicate library folder mapping')
    roots.set(id, [...existing, { source: sourceRoot, target, libraryId }])
  }

  const accountIds = object(request.accounts ?? {}, 'Account mappings')
  unique(Object.values(accountIds).map((id) => required(id, 'Target account')), 'target account mappings')
  const users = new Map<string, Access>()
  for (const [sourceId, value] of Object.entries(accountIds)) {
    if (!sourceUsers.some((user) => user.id === sourceId)) throw new Error('Unknown source account')
    const targetId = required(value, 'Target account')
    const user = UUID.test(targetId) && await User.findByPk(targetId, { transaction })
    if (!user || user.get('disabled')) throw new Error('Target account is missing or disabled')
    users.set(sourceId, await accessFor(user))
  }
  const byBook = new Map<string, { user: string; progress: Row }[]>()
  for (const user of sourceUsers) {
    const userId = required(user.id, 'User ID')
    const entries = list(user.mediaProgress ?? [], 'Account progress', 10000)
    for (const entry of entries) {
      const progress = object(entry, 'Progress')
      if (progress.episodeId) continue
      const id = required(progress.libraryItemId, 'Progress item ID')
      const prior = byBook.get(id) ?? []
      const index = prior.findIndex((row) => row.user === userId)
      if (index === -1) prior.push({ user: userId, progress })
      else if ((num(progress.lastUpdate) ?? 0) > (num(prior[index].progress.lastUpdate) ?? 0)) prior[index] = { user: userId, progress }
      byBook.set(id, prior)
    }
  }

  const transactionFields = { transaction }
  const books: PreparedBook[] = []
  const fileOwners = new Map<string, PreparedBook>()
  for (const item of items) {
    const id = required(item.id, 'Item ID')
    const media = object(item.media ?? {}, 'Item media')
    const metadata = object(media.metadata ?? {}, 'Item metadata')
    const title = text(metadata.title, 255) ?? id
    const book: PreparedBook = { id, title, status: 'unsupported', notes: [] }
    books.push(book)
    if (item.mediaType !== 'book' || !text(metadata.title, 255) || !Array.isArray(media.audioFiles) || !media.audioFiles.length) {
      book.notes.push('Only expanded Audiobookshelf audiobook items are supported')
      continue
    }
    const record = await ImportMap.findOne({ where: { source: SOURCE, sourceType: 'book', sourceId: digest([instance, id]) }, ...transactionFields })
    if (record) {
      book.status = 'already-imported'
      book.notes.push('This source item has already been committed')
      continue
    }
    const mappings = roots.get(String(item.libraryId))
    if (!mappings?.length) {
      book.status = 'unmapped-library'
      continue
    }
    const sourceFiles = list(media.audioFiles, 'Audio files', 500).map((value) => object(value, 'Audio file'))
    sourceFiles.sort((a, b) => (num(a.index) ?? Infinity) - (num(b.index) ?? Infinity))
    const files: FileInput[] = []
    const revisions: string[] = []
    for (const [index, audio] of sourceFiles.entries()) {
      const meta = object(audio.metadata ?? {}, 'Audio file metadata')
      const original = required(meta.path, 'Audio source path', 4096)
      const candidates = mappings.flatMap((rule) => {
        const parts = sourceSegments(rule.source, original)
        return parts ? [{ rule, parts }] : []
      }).sort((a, b) => a.parts.length - b.parts.length)
      const match = candidates[0]
      if (!match || !AUDIO.has(path.extname(original).toLowerCase()) || (book.targetLibraryId && book.targetLibraryId !== match.rule.libraryId)) {
        book.status = 'unavailable-file'
        book.notes.push('A track has no eligible path mapping or uses an unsupported audio type')
        break
      }
      book.targetLibraryId = match.rule.libraryId
      const full = path.resolve(match.rule.target, ...match.parts)
      const actual = await realpath(full).catch(() => undefined)
      const info = actual && contains(path.relative(match.rule.target, actual)) ? await stat(actual).catch(() => undefined) : undefined
      if (!info?.isFile()) {
        book.status = 'unavailable-file'
        book.notes.push('A track is missing or resolves outside the mapped media folder')
        break
      }
      const key = pathHash(full)
      const earlier = fileOwners.get(key)
      if (earlier || await File.findOne({ where: { pathHash: key }, attributes: ['id'], ...transactionFields })) {
        book.status = 'file-conflict'
        book.notes.push('A track is already catalogued or appears more than once in the snapshot')
        if (earlier && earlier !== book) {
          earlier.status = 'file-conflict'
          earlier.notes.push('A track also appears in another snapshot item')
        }
        break
      }
      fileOwners.set(key, book)
      files.push({ path: full, size: info.size, mtime: info.mtime, trackIndex: index + 1, durationSec: num(audio.duration) })
      revisions.push(`${actual}:${info.size}:${info.mtimeMs}`)
    }
    if (!files.length || files.length !== sourceFiles.length) continue
    chaptersByTrack(media.chapters, files)
    const series = Array.isArray(metadata.series) ? metadata.series.map((entry) => {
      const row = object(entry, 'Series')
      return { name: required(row.name, 'Series name'), position: text(String(row.sequence ?? ''), 20) }
    }) : []
    const holdingId = deterministicId(instance, id)
    const existingTitle = await Work.findOne({ where: { title }, attributes: ['id'], ...transactionFields })
    if (existingTitle) book.notes.push('This title also exists in Biblionox. This import creates a separate work; it does not merge editions.')
    book.status = 'ready'
    book.revisions = revisions
    book.holdingId = holdingId
    book.input = {
      title,
      subtitle: text(metadata.subtitle, 255),
      description: text(metadata.description, 100_000),
      contributors: contributors(metadata.authors, 'author'),
      series,
      editions: [{
        format: 'audiobook',
        language: text(metadata.language, 24),
        isbn: text(metadata.isbn, 17),
        asin: text(metadata.asin, 20),
        publisher: text(metadata.publisher, 255),
        durationSec: num(media.duration),
        contributors: contributors(metadata.narrators, 'narrator'),
        holdings: [{ id: holdingId, kind: 'local', libraryId: book.targetLibraryId, files }]
      }]
    }
    book.mappedProgress = (byBook.get(id) ?? []).flatMap(({ user, progress }) => {
      const target = users.get(user)
      if (!target) {
        book.notes.push(`Progress omitted for unmapped account ${user}`)
        return []
      }
      // The imported work has no age rating or tags.
      if (!holdingAllowed(target, book.targetLibraryId) || (target.maxAge !== null && !target.includeUnrated)) {
        book.notes.push(`Progress omitted for account ${user} without access to this work`)
        return []
      }
      const at = num(progress.lastUpdate)
      const date = at === undefined ? undefined : new Date(at)
      return [{
        userId: target.userId,
        holdingId,
        at: date && Number.isFinite(date.getTime()) ? date : undefined,
        positionSec: num(progress.currentTime),
        fraction: Math.min(1, num(progress.progress) ?? 0),
        finished: progress.isFinished === true,
        device: SOURCE
      }]
    })
  }

  const version = digest([request.snapshot, request.libraries, request.accounts ?? {}, books])
  return { instance, sourceVersion, version, books }
}

function deterministicId(instance: string, id: string) {
  const hex = digest([SOURCE, 'holding', instance, id])
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export async function previewAudiobookshelf(input: unknown) {
  const plan = await prepare(input)
  return {
    version: plan.version,
    sourceVersion: plan.sourceVersion,
    items: plan.books.map(({ id, title, status, notes, targetLibraryId, input, mappedProgress }) => ({
      id, title, status, notes, targetLibraryId,
      tracks: input?.editions?.[0].holdings?.[0].files?.length ?? 0,
      chapters: input?.editions?.[0].holdings?.[0].files?.reduce((total, track) => total + (track.chapters?.length ?? 0), 0) ?? 0,
      mappedAccounts: mappedProgress?.length ?? 0
    }))
  }
}

export async function applyAudiobookshelf(sequelize: Sequelize, input: unknown) {
  const request = object(input, 'Migration')
  const expected = required(request.previewVersion, 'Preview version')
  const ids = list(request.itemIds, 'Selected items', 1000).map((id) => required(id, 'Selected item ID'))
  if (!ids.length) throw new Error('Select at least one item')
  unique(ids, 'selected items')
  return sequelize.transaction(async (transaction) => {
    const plan = await prepare(input, transaction)
    if (plan.version !== expected) throw new Error('Migration changed since preview. Preview it again before applying.')
    let books = 0
    let progress = 0
    for (const id of ids) {
      const row = plan.books.find((book) => book.id === id)
      if (row?.status === 'already-imported') continue
      if (row?.status !== 'ready' || !row.input || !row.holdingId) throw new Error(`Selected item ${id} is not ready`)
      await addWork(sequelize, row.input, transaction)
      await ImportMap.create({ source: SOURCE, sourceType: 'book', sourceId: digest([plan.instance, id]), targetType: 'holding', targetId: row.holdingId }, { transaction })
      books++
      for (const event of row.mappedProgress ?? []) {
        await recordProgress(event, transaction, { journal: false })
        progress++
      }
    }
    return { books, progress }
  })
}
