import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import { packPictureFolders } from '../comics/picture-folders.js'
import { refreshPlannerStats } from '../db/stats.js'
import { detectGroup, mediaGroups, type Detected, type Group } from '../housekeeping/inbox.js'
import { offload } from '../jobs/offload.js'
import { indexSoon } from '../search/indexer.js'
import type { JobQueue } from '../jobs/queue.js'
import { inTurn } from '../jobs/turns.js'
import { Op } from 'sequelize'
import { File, Holding, Job, Library, LibraryExclusion, LIBRARY_FORMATS, Podcast, type LibraryType } from '../model/index.js'
import { hashSoonForReaders } from '../sync/jobs.js'
import { record } from '../activity/log.js'
import { BookMatcher, personKey, titleKey } from '../housekeeping/duplicates.js'
import { addEdition, addWork, type WorkInput } from './catalog.js'
import { groupHasDetails, overlayDetails, type FileDetails } from './file-details.js'
import { applyFileDetails, keepFileDetails } from './file-details-db.js'
import { classifyFile } from './library-types.js'
import { peopleIn } from './names.js'
import { changeTime, checkListedFiles, followMovedFiles } from './moved.js'
import { pathHash } from './paths.js'
import { addPeriodicalIssue, readPeriodical, sameIssue } from './periodicals.js'

export const LIBRARY_SCAN_JOB = 'library.scan'

export interface ScanReport {
  added: number
  /** Of those added, how many joined a book already here as another format or copy. */
  joined: number
  known: number
  /** Files added to books the library already had (a new track in an audiobook's folder). */
  filesAdded: number
  /** Files that were moved or renamed on disk since the last scan, and stayed with their book. */
  moved: number
  /** Books already here whose details were brought in line with what their files say. */
  updated: number
  /** Files the library lists that are no longer on disk. They are kept and shown on the Health page. */
  missing: number
  /** Folders that could not be read, with the reason. */
  problems: string[]
}

/** What a group's folder and file names say about it, before anything is read from inside the files. */
function guessGroup(type: LibraryType, g: Group, root: string): Detected {
  const d = detectGroup(g, root)
  // Comics and manga sit in "Series (Year)/issue files": the folder names the series, not who wrote it.
  if ((type === 'comics' || type === 'manga') && d.from === 'filename' && !d.series && path.resolve(path.dirname(g.path)) !== root) {
    const folder = path.basename(path.dirname(g.path))
    d.series = folder.replace(/\s*\(\d{4}\)\s*$/, '').trim() || folder
    d.position = /(\d+(?:\.\d+)?)\s*(?:\([^)]*\)\s*)*$/.exec(d.title)?.[1]?.replace(/^0+(?=\d)/, '')
    if (d.authors.length === 1 && d.authors[0] === folder) d.authors = []
  }
  return d
}

/** The details inside a book's files (see file-details.ts), read off the main thread. */
const readDetails = (files: string[]) => offload<FileDetails | null>('library/file-details', 'readFileDetails', [files]).catch(() => null)

/**
 * Reads a known book's file again when it is new to this or has changed on disk, and brings the
 * book in line with it. Returns whether the book changed.
 */
async function rereadDetails(type: LibraryType, g: Group, root: string, row: File): Promise<boolean> {
  const st = await stat(g.files[0]).catch(() => null)
  if (!st) return false
  const readAt = row.get('detailsMtime') as Date | null
  if (readAt && new Date(readAt).getTime() === changeTime(st.mtimeMs).getTime()) return false
  const details = await readDetails(g.files)
  const previous = (row.get('details') as FileDetails | null) ?? null
  const changed = details && JSON.stringify(details) !== JSON.stringify(previous) ? await applyFileDetails({ holdingId: row.get('holdingId') as string }, details, guessGroup(type, g, root), previous) : false
  await row.update({ detailsMtime: changeTime(st.mtimeMs), details })
  return changed
}

/**
 * Adds the books already sitting in a library's folders, where they are: nothing is moved or
 * renamed. Files the library knows already are skipped, so a scan can run again at any time.
 * Titles, authors and series come from a sidecar, else from inside the files where they say, else
 * from the folder and file names.
 * New downloads and loose files go through the inbox instead, which files them by template.
 */
export async function scanLibrary(sequelize: Sequelize, libraryId: string, onProgress?: (done: number, total: number) => Promise<void> | void, signal?: AbortSignal): Promise<ScanReport> {
  const library = await Library.findByPk(libraryId)
  if (!library) throw new Error('Library not found')
  const type = library.get('type') as LibraryType
  const formats = LIBRARY_FORMATS[type]
  const report: ScanReport = { added: 0, joined: 0, known: 0, filesAdded: 0, moved: 0, updated: 0, missing: 0, problems: [] }
  const folders = (library.get('folders') as string[] | null) ?? []
  // Episodes of subscribed shows are kept by the podcast feature, not as books.
  const showFolders = (await Podcast.findAll({ attributes: ['folder'], where: { folder: { [Op.ne]: null } } })).map((p) => path.resolve(p.get('folder') as string))
  const inShowFolder = (p: string) => showFolders.some((f) => p === f || p.startsWith(f + path.sep))
  const joinBooks = type !== 'periodicals' && (library.get('settings') as { joinBooks?: boolean } | null)?.joinBooks !== false
  // A periodical's title and date come from where its issue sits, not from the file.
  const reads = type !== 'periodicals' && (library.get('settings') as { readDetails?: boolean } | null)?.readDetails !== false
  const carries = (g: Group) => reads && groupHasDetails(g.files)
  const packs = (type === 'comics' || type === 'manga') && !!(library.get('settings') as { packPictures?: boolean } | null)?.packPictures
  let matcher: BookMatcher | null = null
  const excluded = new Set((await LibraryExclusion.findAll({ attributes: ['pathHash'] })).map((x) => x.get('pathHash') as string))
  const found: { root: string; groups: Group[] }[] = []
  for (const folder of folders) {
    const root = path.resolve(folder)
    if (!existsSync(root)) {
      report.problems.push(`${folder}: the folder does not exist (is it mounted into the container?)`)
      continue
    }
    if (packs) report.problems.push(...(await packPictureFolders(root, excluded, signal)))
    const groups = (await mediaGroups(root, signal))
      .filter((g) => formats.includes(g.format) && !inShowFolder(path.resolve(g.path)) && (type !== 'periodicals' || classifyFile(type, g.path).kind === 'media'))
      // Files taken out of the library on purpose (a removed duplicate) stay out.
      .map((g) => (excluded.size ? { ...g, files: g.files.filter((f) => !excluded.has(pathHash(f))) } : g))
      .filter((g) => g.files.length)
    found.push({ root, groups })
  }
  // Before anything is added: a file that only moved goes on being the book it was.
  const rootOf = new Map(found.flatMap(({ root, groups }) => groups.map((g) => [g, root] as const)))
  const { moved, prints } = await followMovedFiles(sequelize, libraryId, [...rootOf.keys()], {
    signal,
    // An issue is dated and named by where it sits, so one put under another date is another issue.
    accept: type === 'periodicals' ? async (g, holdingId) => sameIssue(rootOf.get(g)!, g.path, holdingId) : undefined
  })
  report.moved = moved
  const printed = (file: string) => {
    const p = prints.get(file)
    return p ? { fingerprint: p.fingerprint, fingerprintMtime: p.fingerprintMtime } : {}
  }
  for (const { root, groups } of found) {
    for (const [i, g] of groups.entries()) {
      // Paused, cancelled or shutting down: stop here. What was added stays, and the next scan carries on.
      if (signal?.aborted) return report
      // Any file of the group being known makes it a known book: its first file may be the new one.
      const hashes = g.files.map((f) => pathHash(f))
      const have: File[] = []
      for (let at = 0; at < hashes.length; at += 500) have.push(...(await File.findAll({ attributes: ['id', 'holdingId', 'pathHash', 'detailsMtime', 'details'], where: { pathHash: { [Op.in]: hashes.slice(at, at + 500) } } })))
      if (have.length) {
        report.known++
        if (have.length < g.files.length) {
          try {
            report.filesAdded += await addNewFiles(g, root, have, printed)
          } catch (err) {
            report.problems.push(`${g.path}: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
        if (g.files.length > 1) await renumberTracks(g.files, have[0].get('holdingId') as string)
        // What was read, and when, is kept with the book's first file.
        const lead = have.find((f) => f.get('pathHash') === hashes[0])
        if (lead && carries(g)) {
          try {
            if (await rereadDetails(type, g, root, lead)) report.updated++
          } catch (err) {
            report.problems.push(`${g.path}: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
        continue
      }
      try {
        const details = carries(g) ? await readDetails(g.files) : null
        const d = overlayDetails(guessGroup(type, g, root), details)
        const mtime = carries(g) ? await stat(g.files[0]).then((st) => changeTime(st.mtimeMs), () => undefined) : undefined
        const ownFolder = g.path !== d.files[0].path
        const issue = type === 'periodicals' ? readPeriodical(root, g.path) : null
        const authors = (issue && d.from !== 'sidecar' ? [] : d.authors).filter(Boolean)
        const input: WorkInput = {
          title: d.title,
          description: d.description,
          language: d.language,
          contributors: [...authors.map((name) => ({ name, role: type === 'comics' || type === 'manga' ? ('writer' as const) : ('author' as const) })), ...(details?.credits ?? [])],
          series: d.series ? [{ name: d.series, position: d.position }] : [],
          editions: [
            {
              format: g.format,
              releaseDate: issue?.issueDate ?? details?.publishedDate,
              isbn: d.isbn,
              asin: details?.asin,
              publisher: d.publisher,
              contributors: peopleIn(d.narrator ?? '').map((name) => ({ name, role: 'narrator' as const })),
              holdings: [{ kind: 'local', libraryId, folder: ownFolder ? g.path : path.dirname(g.path), files: d.files.map((f) => ({ path: f.path, size: f.size, mime: f.mime, trackIndex: f.trackIndex, ...printed(f.path), ...(mtime && f.path === g.files[0] ? { detailsMtime: mtime, details } : {}) })) }]
            }
          ]
        }
        const codes = [d.isbn]
        const facts = { authors: new Set(authors.map((name) => personKey(name))), language: d.language, series: d.series && d.position ? new Map([[titleKey(d.series), String(d.position)]]) : undefined }
        if (issue) await addPeriodicalIssue(sequelize, input, issue)
        else {
          // A new format or copy of a book that is already here joins it, unless the library says not to.
          matcher = joinBooks ? (matcher ?? (await BookMatcher.load())) : null
          const into = matcher?.find(d.title, facts, codes)
          if (into) {
            await addEdition(sequelize, into, input.editions![0])
            await record('Scan added a format or copy', { workId: into, summary: path.basename(g.path) })
            report.joined++
          } else {
            const work = await addWork(sequelize, input)
            matcher?.addKnown(work.get('id') as string, d.title, facts, codes)
            if (details) await keepFileDetails(work.get('id') as string, { ...d, authors }, details)
          }
        }
        report.added++
      } catch (err) {
        report.problems.push(`${g.path}: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (onProgress && i % 50 === 0) await onProgress(i, groups.length)
    }
  }
  // Nothing listed is removed when its file is gone: a folder that is empty or not there is far more
  // often a drive that isn't mounted than a library that was deleted, and removing the books would
  // take their progress and highlights with them.
  report.missing = (await checkListedFiles(libraryId, found.map((f) => f.root), signal)).missing
  if (report.added) await refreshPlannerStats(sequelize)
  return report
}

/**
 * Puts a book's tracks in number order when they are listed in plain alphabetical order, where
 * "10" comes before "2". Any other order was chosen (by an import, say) and is left alone.
 */
async function renumberTracks(files: string[], holdingId: string) {
  const rows = await File.findAll({ attributes: ['id', 'path', 'trackIndex'], where: { holdingId } })
  if (rows.length !== files.length) return
  const place = new Map(files.map((f, i) => [pathHash(f), i]))
  const pathOf = (f: File) => f.get('path') as string
  if (rows.some((r) => !place.has(pathHash(pathOf(r))) || r.get('trackIndex') == null)) return
  const listed = rows.slice().sort((a, b) => (a.get('trackIndex') as number) - (b.get('trackIndex') as number))
  const alphabetical = rows.map(pathOf).sort()
  if (listed.some((r, i) => pathOf(r) !== alphabetical[i])) return
  if (listed.every((r, i) => place.get(pathHash(pathOf(r))) === i)) return
  for (const r of rows) await r.update({ trackIndex: place.get(pathHash(pathOf(r)))! + 1 })
}

/** Adds the files of a known book that the library doesn't list yet, to the copy the rest belong to. */
async function addNewFiles(g: { files: string[] } & Parameters<typeof detectGroup>[0], root: string, have: File[], printed: (file: string) => object): Promise<number> {
  const known = new Set(have.map((f) => f.get('pathHash') as string))
  // Tracks of one audiobook live in one copy; go with the copy most of them are in.
  const counts = new Map<string, number>()
  for (const f of have) counts.set(f.get('holdingId') as string, (counts.get(f.get('holdingId') as string) ?? 0) + 1)
  const holdingId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]
  let added = 0
  for (const f of detectGroup(g, root).files) {
    const hash = pathHash(f.path)
    if (known.has(hash)) continue
    await File.create({ path: f.path, size: f.size, mime: f.mime, trackIndex: f.trackIndex, holdingId, pathHash: hash, ...printed(f.path) })
    added++
  }
  return added
}

/** Audiobook copies in a library with audio files whose length isn't known yet. */
export async function audioHoldingsToProbe(libraryId: string): Promise<string[]> {
  const files = await File.findAll({
    attributes: ['holdingId'],
    where: { durationSec: null, mime: { [Op.like]: 'audio/%' } },
    include: [{ model: Holding, as: 'holding', attributes: [], where: { libraryId } }],
    raw: true
  })
  return [...new Set(files.map((f) => (f as unknown as { holdingId: string }).holdingId))]
}

export function defineLibraryJobs(queue: JobQueue, sequelize: Sequelize) {
  queue.define<{ libraryId: string }, { report?: ScanReport }>(LIBRARY_SCAN_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'scan',
        async run(ctx) {
          // One library at a time: two side by side wouldn't see each other's new books, and an
          // audiobook would not join the ebook the other one just added.
          ctx.state.report = await inTurn('library.scan', () => scanLibrary(sequelize, ctx.payload.libraryId, undefined, ctx.signal))
          // Audiobooks need their lengths and chapters before the players can find their way around.
          for (const holdingId of await audioHoldingsToProbe(ctx.payload.libraryId)) await queue.enqueue('audio.probe', { holdingId })
          // New and changed books become searchable inside soon after a scan.
          const changed = ctx.state.report.added + ctx.state.report.filesAdded + ctx.state.report.updated
          if (changed) await indexSoon(queue).catch(() => undefined)
          if (changed) await hashSoonForReaders(queue).catch(() => undefined)
        }
      }
    ]
  })

  queue.every(LIBRARY_SCAN_ALL_JOB, () => scanEveryMinutes() * 60_000)
  queue.define<Record<string, never>, { libraries?: number }>(LIBRARY_SCAN_ALL_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'queue scans',
        async run(ctx) {
          const busy = new Set(
            (await Job.findAll({ attributes: ['payload'], where: { type: LIBRARY_SCAN_JOB, status: { [Op.in]: ['queued', 'running', 'paused'] } } })).map((j) => (j.get('payload') as { libraryId?: string }).libraryId)
          )
          const libraries = (await Library.findAll({ attributes: ['id', 'type', 'folders'] })).filter((l) => l.get('type') !== 'physical' && ((l.get('folders') as string[] | null) ?? []).length)
          ctx.state.libraries = 0
          for (const l of libraries) {
            if (busy.has(l.get('id') as string)) continue
            await queue.enqueue(LIBRARY_SCAN_JOB, { libraryId: l.get('id') })
            ctx.state.libraries++
          }
        }
      }
    ]
  })
}

/** What the last finished scan of each library found, with the files it couldn't add and why. */
export async function lastScans(): Promise<Map<string, { finishedAt: Date | null; added: number; missing: number; error: string | null; problems: string[]; moreProblems: number }>> {
  const jobs = await Job.findAll({ where: { type: LIBRARY_SCAN_JOB, status: { [Op.in]: ['done', 'failed'] } }, order: [['createdAt', 'DESC']], limit: 200 })
  const scans: Awaited<ReturnType<typeof lastScans>> = new Map()
  for (const j of jobs) {
    const { libraryId } = (j.get('payload') ?? {}) as { libraryId?: string }
    if (!libraryId || scans.has(libraryId)) continue
    const report = ((j.get('state') ?? {}) as { report?: ScanReport }).report
    const problems = report?.problems ?? []
    scans.set(libraryId, {
      finishedAt: j.get('finishedAt') as Date | null,
      added: report?.added ?? 0,
      missing: report?.missing ?? 0,
      error: j.get('error') as string | null,
      problems: problems.slice(0, 50),
      moreProblems: Math.max(0, problems.length - 50)
    })
  }
  return scans
}

export const LIBRARY_SCAN_ALL_JOB = 'library.scan-all'

/** How often every library is looked over for new books, from LIBRARY_SCAN_MINUTES. 0 turns it off. */
export function scanEveryMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LIBRARY_SCAN_MINUTES
  if (raw === undefined || raw.trim() === '') return 60
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.max(5, Math.round(n)) : 0
}

/** Looks for new books shortly after startup and then on the schedule, so files copied in appear by themselves. */
export async function scheduleLibraryScans(queue: JobQueue) {
  if (!scanEveryMinutes()) return
  await queue.schedule(LIBRARY_SCAN_ALL_JOB, 2 * 60_000)
}
