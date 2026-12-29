import type { MetadataCandidate } from '@biblionox/sdk'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import { addWork } from '../library/catalog.js'
import { matchBook } from '../library/match.js'
import { recordProvider } from '../library/metadata.js'
import { hiddenName } from '../library/library-types.js'
import { byName, byPath, discOf } from '../library/natural.js'
import { peopleIn } from '../library/names.js'
import { pathHash } from '../library/paths.js'
import { File, InboxItem, Library, LIBRARY_FORMATS, Setting, type Format, type LibraryType } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { parseOpf } from '../importers/opf.js'
import { applyInboxRules, busyInboxPaths } from '../noctiflux/runs.js'
import { applyMoves, planRename } from './rename.js'
import { formatOfFile, keptWithBook, mimeOf } from '../library/media-types.js'
import { groupHasDetails, overlayDetails, type FileDetails } from '../library/file-details.js'
import { offload } from '../jobs/offload.js'



export const INBOX_SETTING = 'inbox.folder'
export const INBOX_SCAN_JOB = 'inbox.scan'

export async function inboxFolder(): Promise<string | null> {
  const row = await Setting.findByPk(INBOX_SETTING)
  return (row?.get('value') as string) || process.env.INBOX_DIR || null
}

export interface Detected {
  title: string
  authors: string[]
  series?: string
  position?: string
  isbn?: string
  description?: string
  publisher?: string
  language?: string
  narrator?: string
  /** Where each guess came from: "sidecar" or "filename". */
  from: 'sidecar' | 'filename'
  files: { path: string; size: number; mime?: string; trackIndex?: number }[]
}


/**
 * Guesses title, author and series from a file or folder name. Understands
 * "Author - Title", "Author - Series 3 - Title", "Title (Author)" and "Series #3 - Title".
 */
export function guessFromName(name: string): Pick<Detected, 'title' | 'authors' | 'series' | 'position'> {
  const base = name
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    // "(Unabridged)", "(2019)" and the like describe the copy, not who wrote it.
    .replace(/\s*\((?:un)?abridged\)|\s*\((?:dramati[sz]ed|full cast|retail|audio ?book|e-?book|epub|\d{4})\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  const parts = base.split(/\s+-\s+/)
  const seriesPart = (s: string) => /^(.*?)[\s,]*(?:#|book\s+|vol(?:ume)?\.?\s*)?(\d+(?:\.\d+)?)$/i.exec(s.trim())
  if (parts.length >= 3) {
    const sp = seriesPart(parts[1])
    return { authors: [parts[0]], title: parts.slice(2).join(' - '), series: sp?.[1] || undefined, position: sp?.[2] }
  }
  if (parts.length === 2) {
    const sp = seriesPart(parts[0])
    if (sp && sp[1] && /#|book|vol/i.test(parts[0])) return { authors: [], title: parts[1], series: sp[1], position: sp[2] }
    return { authors: [parts[0]], title: parts[1] }
  }
  const byline = /^(.*)\(([^()]+)\)$/.exec(base)
  if (byline) return { title: byline[1].trim(), authors: [byline[2].trim()] }
  return { title: base, authors: [] }
}

function sidecar(dir: string): Partial<Detected> | null {
  const opf = path.join(dir, 'metadata.opf')
  if (existsSync(opf)) {
    try {
      const d = parseOpf(readFileSync(opf, 'utf8'))
      if (d.title) {
        return {
          title: d.title,
          authors: d.authors,
          series: d.series,
          position: d.seriesIndex,
          isbn: d.identifiers.isbn,
          description: d.description,
          publisher: d.publisher,
          language: d.language
        }
      }
    } catch {
      // A broken sidecar falls back to the name.
    }
  }
  const json = path.join(dir, 'metadata.json')
  if (existsSync(json)) {
    try {
      const d = JSON.parse(readFileSync(json, 'utf8')) as Record<string, unknown>
      if (typeof d.title === 'string') {
        const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : [])
        const series = Array.isArray(d.series) ? String(d.series[0] ?? '') : typeof d.series === 'string' ? d.series : undefined
        const m = series ? /^(.*?)\s*#([\d.]+)$/.exec(series) : null
        return {
          title: d.title,
          authors: list(d.authors),
          narrator: list(d.narrators)[0],
          series: m ? m[1] : series || undefined,
          position: m ? m[2] : undefined,
          isbn: typeof d.isbn === 'string' ? d.isbn : undefined,
          description: typeof d.description === 'string' ? d.description : undefined,
          publisher: typeof d.publisher === 'string' ? d.publisher : undefined,
          language: typeof d.language === 'string' ? d.language : undefined
        }
      }
    } catch {
      // As above.
    }
  }
  return null
}

export interface Group {
  path: string
  format: Format
  files: string[]
  dir: string
}

/**
 * The tracks of an audiobook kept in a folder per disc, in playing order; null when the folders
 * are not the discs of one book. Every folder with something to read or play in it must be a disc
 * of this book, numbered once, so an author's folder with several books in it is never joined up.
 */
async function discTracks(dir: string, folders: string[]): Promise<string[] | null> {
  const plain = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  const book = plain(path.basename(dir))
  const discs = new Map<number, string[]>()
  for (const name of folders) {
    let entries
    try {
      entries = await readdir(path.join(dir, name), { withFileTypes: true })
    } catch {
      return null
    }
    const media = entries.filter((e) => e.isFile() && !hiddenName(e.name, false) && formatOfFile(e.name)).map((e) => e.name)
    const deeper = entries.some((e) => e.isDirectory() && !hiddenName(e.name, true))
    const at = discOf(name)
    if (!at) {
      // A folder of scans or notes beside the discs is fine; one with books in it is not.
      if (media.length || deeper) return null
      continue
    }
    if (at.book && !book.includes(plain(at.book))) return null
    if (deeper || !media.length || discs.has(at.disc) || media.some((n) => formatOfFile(n) !== 'audiobook')) return null
    discs.set(at.disc, media.sort(byName).map((n) => path.join(dir, name, n)))
  }
  if (discs.size < 2) return null
  return [...discs.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, files]) => files)
}

/**
 * Splits the inbox into items: a folder of audio tracks (with no other books in it) is one
 * audiobook, and so is a folder of discs; every other media file is its own item.
 */
export async function mediaGroups(root: string, signal?: AbortSignal): Promise<Group[]> {
  const out: Group[] = []
  // Read folder by folder without blocking: on a big library or a slow disk the walk takes long
  // enough that doing it in one go would hold up every request.
  const walk = async (dir: string, depth: number) => {
    if (depth > 8 || signal?.aborted) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    const media = entries
      .filter((e) => e.isFile() && !hiddenName(e.name, false))
      .map((e) => ({ name: e.name, format: formatOfFile(e.name) }))
      .filter((e): e is { name: string; format: Format } => !!e.format)
      .filter((e, _, all) => !keptWithBook(e.name, all.map((o) => o.name)))
    const audio = media.filter((m) => m.format === 'audiobook')
    const others = media.filter((m) => m.format !== 'audiobook')
    const folders = entries.filter((e) => e.isDirectory() && !hiddenName(e.name, true)).map((e) => e.name)
    if (!media.length && dir !== root && folders.length > 1 && folders.some((f) => discOf(f))) {
      const files = await discTracks(dir, folders)
      if (files) return void out.push({ path: dir, format: 'audiobook', files, dir })
    }
    if (audio.length && dir !== root && !others.length) {
      out.push({ path: dir, format: 'audiobook', files: audio.map((a) => path.join(dir, a.name)).sort(byPath), dir })
    } else {
      for (const m of media) out.push({ path: path.join(dir, m.name), format: m.format, files: [path.join(dir, m.name)], dir })
    }
    for (const name of folders) await walk(path.join(dir, name), depth + 1)
  }
  await walk(root, 0)
  return out
}

export function detectGroup(group: Group, root: string): Detected {
  const ownFolder = group.dir !== root && (group.files.length > 1 || group.format === 'audiobook')
  const fromSidecar = ownFolder || group.dir !== root ? sidecar(group.dir) : null
  const name = ownFolder ? path.basename(group.dir) : path.basename(group.path)
  const guess = guessFromName(name)
  // A "Author/Title" folder layout gives the author when the name doesn't.
  if (!guess.authors.length && group.dir !== root) {
    // "Author/Title/Title.epub": a single file in a folder named after it sits in the book's own
    // folder too, so its author is one folder further up, not the folder that repeats the title.
    const plain = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    const inOwnFolder = ownFolder || plain(guessFromName(path.basename(group.dir)).title) === plain(guess.title)
    const parent = inOwnFolder ? path.basename(path.dirname(group.dir)) : path.basename(group.dir)
    if (parent && path.resolve(path.dirname(inOwnFolder ? group.dir : group.path)) !== path.resolve(root)) guess.authors = [parent]
  }
  const files = group.files.map((f, i) => {
    const st = statSync(f)
    return { path: f, size: st.size, mime: mimeOf(f), trackIndex: group.files.length > 1 ? i + 1 : undefined }
  })
  return { ...guess, ...(fromSidecar ?? {}), authors: fromSidecar?.authors?.length ? fromSidecar.authors : guess.authors, from: fromSidecar ? 'sidecar' : 'filename', files } as Detected
}

/** Finds new files in the inbox folder. Files already in the library or the inbox are skipped. */
export async function scanInbox(root: string, options: { skip?: Set<string> } = {}): Promise<{ added: number; ids: string[] }> {
  if (!existsSync(root)) throw new Error('The inbox folder does not exist')
  const ids: string[] = []
  for (const g of await mediaGroups(path.resolve(root))) {
    // Files Noctiflux is converting come in once it is done, under their new name.
    if (g.files.some((f) => options.skip?.has(f))) continue
    const hash = pathHash(g.path)
    if (await InboxItem.findOne({ where: { pathHash: hash } })) continue
    if (await File.findOne({ where: { pathHash: pathHash(g.files[0]) } })) continue
    // What the file says about itself beats a guess from its name.
    const inside = groupHasDetails(g.files) ? await offload<FileDetails | null>('library/file-details', 'readFileDetails', [g.files]).catch(() => null) : null
    const detected = overlayDetails(detectGroup(g, path.resolve(root)), inside)
    const item = await InboxItem.create({
      path: g.path,
      pathHash: hash,
      status: 'new',
      format: g.format,
      detected,
      candidates: [],
      size: detected.files.reduce((s, f) => s + f.size, 0)
    })
    ids.push(item.get('id') as string)
  }
  return { added: ids.length, ids }
}

/** Asks metadata providers about an inbox item and keeps their answers for the review sheet. */
export async function matchInboxItem(host: PluginHost, id: string, providerOrder: string[]) {
  const item = await InboxItem.findByPk(id)
  if (!item) return
  const d = item.get('detected') as Detected
  const kind = item.get('format') === 'audiobook' ? 'audiobook' : item.get('format') === 'comic' ? 'comic' : 'book'
  const result = await matchBook(host, { title: d.title, author: d.authors[0], isbn: d.isbn, kind }, providerOrder)
  item.set('candidates', result.candidates.slice(0, 8))
  await item.save()
}

export function defineInboxJobs(queue: JobQueue, host: PluginHost | undefined, providerOrder: () => string[]) {
  queue.define<{ folder?: string }, { ids?: string[] }>(INBOX_SCAN_JOB, {
    stages: [
      {
        name: 'scan',
        async run(ctx) {
          const folder = ctx.payload.folder ?? (await inboxFolder())
          if (!folder) throw new Error('No inbox folder is set')
          // The Noctiflux inbox rules go first: archives are unpacked and comics or ebooks
          // converted, and those files wait for Noctiflux instead of being added as they are.
          await applyInboxRules(queue, folder).catch(() => 0)
          ctx.state.ids = (await scanInbox(folder, { skip: await busyInboxPaths() })).ids
        }
      },
      {
        name: 'match',
        async run(ctx) {
          if (!host) return
          const ids = ctx.state.ids ?? []
          for (const [i, id] of ids.entries()) {
            if (ctx.signal.aborted) return
            try {
              await matchInboxItem(host, id, providerOrder())
            } catch {
              // No matches is fine; the review sheet still shows what the scan found.
            }
            await ctx.progress((i + 1) / ids.length)
          }
        }
      }
    ]
  })
}

export interface AcceptInput {
  libraryId: string
  title: string
  authors?: string[]
  series?: string
  position?: string
  isbn?: string
  narrator?: string
  description?: string
  publisher?: string
  language?: string
  /** A provider candidate picked on the review sheet; its description and cover are kept. */
  candidate?: MetadataCandidate & { provider?: string }
  /** File the book into the library folder (default). False leaves the files where they are. */
  move?: boolean
  template?: string
}

/** Turns an inbox item into a book in a library and, by default, moves it into place (undoable). */
export async function acceptInboxItem(sequelize: Sequelize, id: string, input: AcceptInput) {
  const item = await InboxItem.findByPk(id)
  if (!item) throw new Error('Inbox item not found')
  if (item.get('status') !== 'new') throw new Error('This item was already reviewed')
  const library = await Library.findByPk(input.libraryId)
  if (!library) throw new Error('Library not found')
  const format = item.get('format') as Format
  if (!LIBRARY_FORMATS[library.get('type') as LibraryType].includes(format)) throw new Error(`A ${library.get('type')} library can't hold this ${format}`)
  if (!input.title?.trim()) throw new Error('A title is needed')
  // Claimed in one step: a double click, or the inbox rules and a person at the same moment,
  // would otherwise both add the book.
  const [claimed] = await InboxItem.update({ status: 'accepting' }, { where: { id, status: 'new' } })
  if (!claimed) throw new Error('This item was already reviewed')
  try {
    return await acceptClaimed(sequelize, item, library, input)
  } catch (err) {
    await InboxItem.update({ status: 'new', workId: null, libraryId: null }, { where: { id, status: 'accepting' } })
    throw err
  }
}

async function acceptClaimed(sequelize: Sequelize, item: InboxItem, library: Library, input: AcceptInput) {
  const id = item.get('id') as string
  const format = item.get('format') as Format
  const d = item.get('detected') as Detected
  // A folder item (audio tracks) moves as a folder; a single file moves on its own.
  const ownFolder = (item.get('path') as string) !== d.files[0].path
  const folder = ownFolder ? (item.get('path') as string) : path.dirname(d.files[0].path)
  const c = input.candidate

  const work = await addWork(sequelize, {
    title: input.title.trim(),
    description: input.description ?? c?.description,
    language: input.language ?? c?.language,
    contributors: (input.authors ?? []).filter(Boolean).map((name) => ({ name, role: 'author' as const })),
    series: input.series ? [{ name: input.series, position: input.position }] : [],
    editions: [
      {
        format,
        isbn: input.isbn ?? c?.isbn,
        publisher: input.publisher ?? c?.publisher,
        releaseDate: c?.publishedDate?.slice(0, 10),
        contributors: peopleIn(input.narrator ?? '').map((name) => ({ name, role: 'narrator' as const })),
        holdings: [{ kind: 'local', libraryId: input.libraryId, folder, files: d.files.map((f) => ({ path: f.path, size: f.size, mime: f.mime, trackIndex: f.trackIndex })) }]
      }
    ]
  })
  const workId = work.get('id') as string
  // Noted straight away, so a server that stops mid-way knows which book to take back out.
  await InboxItem.update({ workId }, { where: { id } })
  if (c?.provider) for (const field of ['coverUrl', 'subjects', 'description', 'ddc', 'lcc'] as const) if (c[field] !== undefined) await recordProvider('work', workId, c.provider, field, c[field])

  let batchId: string | null = null
  if (input.move !== false) {
    const template = input.template ?? ((library.get('settings') as { template?: string })?.template || undefined)
    try {
      const plan = await planRename({ workIds: [workId], template, filesOnly: !ownFolder })
      const conflict = plan.moves.find((m) => m.conflict)
      if (conflict) throw new Error(conflict.conflict)
      const batch = await applyMoves(sequelize, plan.moves, { kind: 'inbox', label: `Added "${input.title.trim()}" from the inbox`, ref: id })
      batchId = (batch?.get('id') as string) ?? null
    } catch (err) {
      await work.destroy()
      throw err
    }
  }
  await InboxItem.update({ status: 'accepted', workId, libraryId: input.libraryId }, { where: { id } })
  return { workId, batchId }
}

export async function rejectInboxItem(id: string) {
  const item = await InboxItem.findByPk(id)
  if (!item) throw new Error('Inbox item not found')
  item.set('status', 'rejected')
  await item.save()
  return item
}

export const inboxJson = (i: InboxItem) => ({
  id: i.get('id'),
  path: i.get('path'),
  status: i.get('status'),
  format: i.get('format'),
  size: Number(i.get('size') ?? 0),
  detected: i.get('detected'),
  candidates: i.get('candidates'),
  workId: i.get('workId'),
  libraryId: i.get('libraryId'),
  createdAt: i.get('createdAt')
})
