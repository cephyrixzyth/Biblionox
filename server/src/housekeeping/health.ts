import { existsSync, statSync } from 'node:fs'
import { Op } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import {
  Edition,
  File,
  HealthIgnore,
  Holding,
  MetadataValue,
  Series,
  Work,
  WorkContributor,
  WorkSeries
} from '../model/index.js'
import { findDuplicates } from './duplicates.js'
import { hasNoCover } from '../library/covers.js'
import { imageSize } from './image-size.js'

export const HEALTH_KINDS = ['missing-metadata', 'small-cover', 'broken-audio', 'missing-file', 'duplicate', 'series-gap'] as const
export type HealthKind = (typeof HEALTH_KINDS)[number]
export type HealthFix = 'match' | 'remove-missing' | 'remove-duplicate' | 'monitor-series' | 'ignore'

export interface HealthIssue {
  id: string
  kind: HealthKind
  severity: 'info' | 'warning' | 'error'
  title: string
  detail: string
  workIds: string[]
  fileIds?: string[]
  seriesId?: string
  fixes: HealthFix[]
}

/** Covers smaller than this look blurry on a phone. */
export const MIN_COVER = { width: 300, height: 450 }
const IMAGE = /\.(jpe?g|png|webp|gif)$/i
const AUDIO = /\.(mp3|m4b|m4a|aac|flac|ogg|opus|wav)$/i

async function titles(ids: Iterable<string>) {
  const list = [...new Set(ids)]
  const out = new Map<string, string>()
  for (let i = 0; i < list.length; i += 500) {
    for (const w of await Work.findAll({ where: { id: { [Op.in]: list.slice(i, i + 500) } }, attributes: ['id', 'title'] })) {
      out.set(w.get('id') as string, w.get('title') as string)
    }
  }
  return out
}

// The report reads every book and file, so the big lists are asked for as plain rows with only
// the columns used: building a model object for each of them took most of the time.
interface FileRow {
  id: string
  holdingId: string
  path: string
  size: number | string | null
  trackIndex: number | null
  mime: string | null
  durationSec: number | null
}

/** Maps every file to its work through holding and edition, in two flat queries. */
async function fileWorks() {
  const editions = new Map(((await Edition.findAll({ attributes: ['id', 'workId'], raw: true })) as unknown as { id: string; workId: string }[]).map((e) => [e.id, e.workId]))
  const holdings = new Map(((await Holding.findAll({ attributes: ['id', 'editionId'], raw: true })) as unknown as { id: string; editionId: string }[]).map((h) => [h.id, h.editionId]))
  return (holdingId: string) => {
    const workId = editions.get(holdings.get(holdingId) ?? '')
    return workId ? { workId } : null
  }
}

/** Looks through the whole library for problems. Ignored issues are left out. */
export async function healthReport(kinds: readonly HealthKind[] = HEALTH_KINDS): Promise<HealthIssue[]> {
  const issues: HealthIssue[] = []
  const want = new Set(kinds)
  const workOf = await fileWorks()
  const files = (await File.findAll({ attributes: ['id', 'holdingId', 'path', 'size', 'trackIndex', 'mime', 'durationSec'],
    // The order covers are looked for in.
    order: [
      ['trackIndex', 'ASC'],
      ['path', 'ASC']
    ],
    raw: true })) as unknown as FileRow[]
  // Asked once per file, whichever checks want it.
  const onDisk = new Map<string, boolean>()
  const exists = (p: string) => {
    let there = onDisk.get(p)
    if (there === undefined) onDisk.set(p, (there = existsSync(p)))
    return there
  }

  if (want.has('missing-metadata') || want.has('small-cover')) {
    // Whether there is a description, not the text of every one.
    const noDescription = new Set(
      ((await Work.findAll({ attributes: ['id'], where: { [Op.or]: [{ description: null }, { description: '' }] }, raw: true })) as unknown as { id: string }[]).map((w) => w.id)
    )
    const works = (await Work.findAll({ attributes: ['id', 'title'], raw: true })) as unknown as { id: string; title: string }[]
    const authored = new Set(
      ((await WorkContributor.findAll({ attributes: ['workId'], where: { role: { [Op.in]: ['author', 'writer'] } }, raw: true })) as unknown as { workId: string }[]).map((c) => c.workId)
    )
    const provided = (await MetadataValue.findAll({ attributes: ['entityId', 'field'], where: { entityType: 'work', field: { [Op.in]: ['coverUrl', 'description'] } }, raw: true })) as unknown as { entityId: string; field: string }[]
    const hasCoverUrl = new Set(provided.filter((v) => v.field === 'coverUrl').map((v) => v.entityId))
    const hasDescription = new Set(provided.filter((v) => v.field === 'description').map((v) => v.entityId))
    const coverFiles = new Map<string, FileRow>()
    const paths = new Map<string, string[]>()
    for (const f of files) {
      const w = workOf(f.holdingId)
      if (w) {
        const known = paths.get(w.workId)
        if (known) known.push(f.path)
        else paths.set(w.workId, [f.path])
      }
      if (!(f.mime ?? '').startsWith('image/') && !IMAGE.test(f.path)) continue
      if (w && !coverFiles.has(w.workId)) coverFiles.set(w.workId, f)
    }
    // A cover inside a book's own file counts too.
    const noCover = new Set<string>()
    if (want.has('missing-metadata')) {
      const unsure = works.filter((w) => !coverFiles.has(w.id) && !hasCoverUrl.has(w.id))
      for (let i = 0; i < unsure.length; i += 50) {
        await Promise.all(unsure.slice(i, i + 50).map(async (w) => (await hasNoCover(w.id, paths.get(w.id) ?? [])) && noCover.add(w.id)))
      }
    }
    for (const w of works) {
      const id = w.id
      const missing: string[] = []
      if (noDescription.has(id) && !hasDescription.has(id)) missing.push('description')
      if (!authored.has(id)) missing.push('author')
      if (noCover.has(id)) missing.push('cover')
      if (want.has('missing-metadata') && missing.length) {
        issues.push({
          id: `missing-metadata:${id}`,
          kind: 'missing-metadata',
          severity: missing.includes('author') ? 'warning' : 'info',
          title: w.title,
          detail: `No ${missing.join(', ')}`,
          workIds: [id],
          fixes: ['match', 'ignore']
        })
      }
      const cover = coverFiles.get(id)
      if (want.has('small-cover') && cover) {
        const size = imageSize(cover.path)
        if (size && (size.width < MIN_COVER.width || size.height < MIN_COVER.height)) {
          issues.push({
            id: `small-cover:${id}`,
            kind: 'small-cover',
            severity: 'info',
            title: w.title,
            detail: `Cover is ${size.width} × ${size.height}`,
            workIds: [id],
            fileIds: [cover.id],
            fixes: ['match', 'ignore']
          })
        }
      }
    }
  }

  if (want.has('broken-audio')) {
    const broken = new Map<string, { reasons: Set<string>; fileIds: string[]; missing: boolean }>()
    for (const f of files) {
      const p = f.path
      if (!(f.mime ?? '').startsWith('audio/') && !AUDIO.test(p)) continue
      const w = workOf(f.holdingId)
      if (!w) continue
      let reason: string | null = null
      let missing = false
      // One look at the disk says both whether the file is there and whether it is empty.
      const onDiskSize = statSync(p, { throwIfNoEntry: false })?.size
      onDisk.set(p, onDiskSize !== undefined)
      if (onDiskSize === undefined) {
        reason = 'file missing'
        missing = true
      } else if (onDiskSize === 0 || Number(f.size) === 0) reason = 'empty file'
      else if (Number(f.durationSec) === 0 && f.durationSec !== null) reason = 'no playable audio'
      if (!reason) continue
      const entry = broken.get(w.workId) ?? { reasons: new Set<string>(), fileIds: [], missing: true }
      entry.reasons.add(reason)
      entry.fileIds.push(f.id)
      entry.missing &&= missing
      broken.set(w.workId, entry)
    }
    const names = await titles(broken.keys())
    for (const [workId, e] of broken) {
      issues.push({
        id: `broken-audio:${workId}`,
        kind: 'broken-audio',
        severity: 'error',
        title: names.get(workId) ?? 'Unknown',
        detail: `${e.fileIds.length} track${e.fileIds.length === 1 ? '' : 's'}: ${[...e.reasons].sort().join(', ')}`,
        workIds: [workId],
        fileIds: e.fileIds,
        fixes: e.missing ? ['remove-missing', 'ignore'] : ['ignore']
      })
    }
  }

  if (want.has('missing-file')) {
    // Books and comics whose file is gone from disk (audio is covered by "broken audio").
    const gone = new Map<string, string[]>()
    for (const f of files) {
      const p = f.path
      if ((f.mime ?? '').startsWith('audio/') || AUDIO.test(p) || exists(p)) continue
      const w = workOf(f.holdingId)
      if (!w) continue
      gone.set(w.workId, [...(gone.get(w.workId) ?? []), f.id])
    }
    const names = await titles(gone.keys())
    for (const [workId, fileIds] of gone) {
      issues.push({
        id: `missing-file:${workId}`,
        kind: 'missing-file',
        severity: 'error',
        title: names.get(workId) ?? 'Unknown',
        detail: `${fileIds.length} file${fileIds.length === 1 ? ' is' : 's are'} no longer in the library folder. If the drive is not connected, connect it and scan again`,
        workIds: [workId],
        fileIds,
        fixes: ['remove-missing', 'ignore']
      })
    }
  }

  if (want.has('duplicate')) {
    // Grouped and merged on the Duplicates page; listed here so the count shows up with the rest.
    for (const g of await findDuplicates()) {
      const formats = [...new Set(g.copies.map((c) => c.fileType ?? c.format))]
      issues.push({
        id: g.id,
        kind: 'duplicate',
        severity: 'warning',
        title: g.books[0].title,
        detail:
          g.reason === 'extra-copies'
            ? `${g.copies.length} copies (${formats.join(', ')}). Open Duplicates to keep one`
            : `In the library ${g.books.length} times (${formats.join(', ')}). Open Duplicates to merge them`,
        workIds: g.books.map((b) => b.id),
        fixes: ['ignore']
      })
    }
  }

  if (want.has('series-gap')) {
    const links = (await WorkSeries.findAll({ attributes: ['seriesId', 'position'], raw: true })) as unknown as { seriesId: string; position: string | null }[]
    const bySeries = new Map<string, number[]>()
    for (const l of links) {
      const n = Number.parseFloat(l.position ?? '')
      if (!Number.isFinite(n)) continue
      const list = bySeries.get(l.seriesId)
      if (list) list.push(n)
      else bySeries.set(l.seriesId, [n])
    }
    const gapped: { id: string; gaps: number[] }[] = []
    for (const [id, positions] of bySeries) {
      const have = new Set(positions.map(Math.floor))
      const max = Math.floor(Math.max(...positions))
      const gaps: number[] = []
      for (let i = 1; i <= max && gaps.length < 50; i++) if (!have.has(i)) gaps.push(i)
      if (gaps.length) gapped.push({ id, gaps })
    }
    const series = new Map((await Series.findAll({ where: { id: { [Op.in]: gapped.map((g) => g.id).slice(0, 2000) } } })).map((s) => [s.get('id') as string, s]))
    for (const g of gapped) {
      const s = series.get(g.id)
      if (!s) continue
      issues.push({
        id: `series-gap:${g.id}`,
        kind: 'series-gap',
        severity: 'info',
        title: s.get('name') as string,
        detail: `Missing book${g.gaps.length === 1 ? '' : 's'} ${g.gaps.join(', ')}`,
        workIds: [],
        seriesId: g.id,
        fixes: s.get('monitored') ? ['ignore'] : ['monitor-series', 'ignore']
      })
    }
  }

  const ignored = new Set((await HealthIgnore.findAll({ attributes: ['issue'] })).map((i) => i.get('issue') as string))
  return issues.filter((i) => !ignored.has(i.id))
}

/** Carries out one Fix action. Removing a duplicate or missing file only removes it from the library, never from disk. */
export async function applyHealthFix(issue: HealthIssue, fix: HealthFix, queue?: JobQueue): Promise<{ message: string }> {
  if (!issue.fixes.includes(fix)) throw new Error('That fix does not apply to this issue')
  switch (fix) {
    case 'ignore':
      await HealthIgnore.findOrCreate({ where: { issue: issue.id }, defaults: { issue: issue.id } })
      return { message: 'Ignored' }
    case 'match': {
      if (!queue) throw new Error('Job queue is not running')
      for (const workId of issue.workIds) await queue.enqueue('metadata.match-work', { workId })
      return { message: 'Looking up metadata' }
    }
    case 'remove-missing': {
      const ids = (issue.fileIds ?? []).filter((id) => id)
      const gone = (await File.findAll({ where: { id: { [Op.in]: ids } } })).filter((f) => !existsSync(f.get('path') as string))
      for (const f of gone) {
        const holdingId = f.get('holdingId') as string
        await f.destroy()
        // A copy left with no files is an empty shell; take it out too.
        if ((await File.count({ where: { holdingId } })) === 0) await Holding.destroy({ where: { id: holdingId } })
      }
      return { message: `Removed ${gone.length} missing file${gone.length === 1 ? '' : 's'} from the library` }
    }
    case 'remove-duplicate': {
      const [keep, ...extra] = issue.fileIds ?? []
      if (!keep) return { message: 'Nothing to remove' }
      const rows = await File.findAll({ where: { id: { [Op.in]: extra } } })
      for (const f of rows) {
        const holdingId = f.get('holdingId') as string
        await f.destroy()
        // A copy left with no files is an empty shell; take it out too.
        if ((await File.count({ where: { holdingId } })) === 0) await Holding.destroy({ where: { id: holdingId } })
      }
      return { message: `Removed ${rows.length} duplicate${rows.length === 1 ? '' : 's'} from the library; the files stay on disk` }
    }
    case 'monitor-series': {
      if (!issue.seriesId) throw new Error('No series')
      await Series.update({ monitored: true, status: 'wanted' }, { where: { id: issue.seriesId } })
      return { message: 'Series is now monitored for missing books' }
    }
  }
}

export async function unignore(issueId: string) {
  await HealthIgnore.destroy({ where: { issue: issueId } })
}
