import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import { refreshPlannerStats } from '../db/stats.js'
import { detectGroup, mediaGroups } from '../housekeeping/inbox.js'
import { indexSoon } from '../search/indexer.js'
import type { JobQueue } from '../jobs/queue.js'
import { Op } from 'sequelize'
import { File, Holding, Library, LIBRARY_FORMATS, Podcast, type LibraryType } from '../model/index.js'
import { hashSoonForReaders } from '../sync/jobs.js'
import { addWork, type WorkInput } from './catalog.js'
import { classifyFile } from './library-types.js'
import { pathHash } from './paths.js'
import { addPeriodicalIssue, readPeriodical } from './periodicals.js'

export const LIBRARY_SCAN_JOB = 'library.scan'

export interface ScanReport {
  added: number
  known: number
  /** Folders that could not be read, with the reason. */
  problems: string[]
}

/**
 * Adds the books already sitting in a library's folders, where they are: nothing is moved or
 * renamed. Files the library knows already are skipped, so a scan can run again at any time.
 * New downloads and loose files go through the inbox instead, which files them by template.
 */
export async function scanLibrary(sequelize: Sequelize, libraryId: string, onProgress?: (done: number, total: number) => Promise<void> | void): Promise<ScanReport> {
  const library = await Library.findByPk(libraryId)
  if (!library) throw new Error('Library not found')
  const type = library.get('type') as LibraryType
  const formats = LIBRARY_FORMATS[type]
  const report: ScanReport = { added: 0, known: 0, problems: [] }
  const folders = (library.get('folders') as string[] | null) ?? []
  // Episodes of subscribed shows are kept by the podcast feature, not as books.
  const showFolders = (await Podcast.findAll({ attributes: ['folder'], where: { folder: { [Op.ne]: null } } })).map((p) => path.resolve(p.get('folder') as string))
  const inShowFolder = (p: string) => showFolders.some((f) => p === f || p.startsWith(f + path.sep))
  for (const folder of folders) {
    const root = path.resolve(folder)
    if (!existsSync(root)) {
      report.problems.push(`${folder}: the folder does not exist (is it mounted into the container?)`)
      continue
    }
    const groups = mediaGroups(root).filter(
      (g) => formats.includes(g.format) && !inShowFolder(path.resolve(g.path)) && (type !== 'periodicals' || classifyFile(type, g.path).kind === 'media')
    )
    for (const [i, g] of groups.entries()) {
      if (await File.findOne({ attributes: ['id'], where: { pathHash: pathHash(g.files[0]) } })) {
        report.known++
        continue
      }
      try {
        const d = detectGroup(g, root)
        const ownFolder = g.path !== d.files[0].path
        const issue = type === 'periodicals' ? readPeriodical(root, g.path) : null
        const input: WorkInput = {
          title: d.title,
          description: d.description,
          language: d.language,
          contributors: (issue && d.from !== 'sidecar' ? [] : d.authors).filter(Boolean).map((name) => ({ name, role: type === 'comics' || type === 'manga' ? ('writer' as const) : ('author' as const) })),
          series: d.series ? [{ name: d.series, position: d.position }] : [],
          editions: [
            {
              format: g.format,
              releaseDate: issue?.issueDate,
              isbn: d.isbn,
              publisher: d.publisher,
              contributors: d.narrator ? [{ name: d.narrator, role: 'narrator' as const }] : [],
              holdings: [{ kind: 'local', libraryId, folder: ownFolder ? g.path : path.dirname(g.path), files: d.files.map((f) => ({ path: f.path, size: f.size, mime: f.mime, trackIndex: f.trackIndex })) }]
            }
          ]
        }
        if (issue) await addPeriodicalIssue(sequelize, input, issue)
        else await addWork(sequelize, input)
        report.added++
      } catch (err) {
        report.problems.push(`${g.path}: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (onProgress && i % 50 === 0) await onProgress(i, groups.length)
    }
  }
  if (report.added) await refreshPlannerStats(sequelize)
  return report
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
          ctx.state.report = await scanLibrary(sequelize, ctx.payload.libraryId)
          // Audiobooks need their lengths and chapters before the players can find their way around.
          for (const holdingId of await audioHoldingsToProbe(ctx.payload.libraryId)) await queue.enqueue('audio.probe', { holdingId })
          // New and changed books become searchable inside soon after a scan.
          if (ctx.state.report.added) await indexSoon(queue).catch(() => undefined)
          if (ctx.state.report.added) await hashSoonForReaders(queue).catch(() => undefined)
        }
      }
    ]
  })
}
