import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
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

/** Maps every file to its work through holding and edition, in three flat queries. */
async function fileWorks() {
  const editions = new Map((await Edition.findAll({ attributes: ['id', 'workId', 'format'] })).map((e) => [e.get('id') as string, e]))
  const holdings = new Map((await Holding.findAll({ attributes: ['id', 'editionId'] })).map((h) => [h.get('id') as string, h.get('editionId') as string]))
  return (holdingId: string) => {
    const e = editions.get(holdings.get(holdingId) ?? '')
    return e ? { workId: e.get('workId') as string, format: e.get('format') as string } : null
  }
}

/** Looks through the whole library for problems. Ignored issues are left out. */
export async function healthReport(kinds: readonly HealthKind[] = HEALTH_KINDS): Promise<HealthIssue[]> {
  const issues: HealthIssue[] = []
  const want = new Set(kinds)
  const workOf = await fileWorks()
  const files = await File.findAll({ attributes: ['id', 'holdingId', 'path', 'size', 'mime', 'contentHash', 'durationSec', 'createdAt'] })

  if (want.has('missing-metadata') || want.has('small-cover')) {
    const works = await Work.findAll({ attributes: ['id', 'title', 'description'] })
    const authored = new Set(
      (await WorkContributor.findAll({ attributes: ['workId'], where: { role: { [Op.in]: ['author', 'writer'] } } })).map((c) => c.get('workId') as string)
    )
    const provided = await MetadataValue.findAll({ attributes: ['entityId', 'field'], where: { entityType: 'work', field: { [Op.in]: ['coverUrl', 'description'] } } })
    const hasCoverUrl = new Set(provided.filter((v) => v.get('field') === 'coverUrl').map((v) => v.get('entityId') as string))
    const hasDescription = new Set(provided.filter((v) => v.get('field') === 'description').map((v) => v.get('entityId') as string))
    const coverFiles = new Map<string, File>()
    for (const f of files) {
      const mime = (f.get('mime') as string) ?? ''
      if (!mime.startsWith('image/') && !IMAGE.test(f.get('path') as string)) continue
      const w = workOf(f.get('holdingId') as string)
      if (w && !coverFiles.has(w.workId)) coverFiles.set(w.workId, f)
    }
    for (const w of works) {
      const id = w.get('id') as string
      const missing: string[] = []
      if (!w.get('description') && !hasDescription.has(id)) missing.push('description')
      if (!authored.has(id)) missing.push('author')
      if (!coverFiles.has(id) && !hasCoverUrl.has(id)) missing.push('cover')
      if (want.has('missing-metadata') && missing.length) {
        issues.push({
          id: `missing-metadata:${id}`,
          kind: 'missing-metadata',
          severity: missing.includes('author') ? 'warning' : 'info',
          title: w.get('title') as string,
          detail: `No ${missing.join(', ')}`,
          workIds: [id],
          fixes: ['match', 'ignore']
        })
      }
      const cover = coverFiles.get(id)
      if (want.has('small-cover') && cover) {
        const size = imageSize(cover.get('path') as string)
        if (size && (size.width < MIN_COVER.width || size.height < MIN_COVER.height)) {
          issues.push({
            id: `small-cover:${id}`,
            kind: 'small-cover',
            severity: 'info',
            title: w.get('title') as string,
            detail: `Cover is ${size.width} × ${size.height}`,
            workIds: [id],
            fileIds: [cover.get('id') as string],
            fixes: ['match', 'ignore']
          })
        }
      }
    }
  }

  if (want.has('broken-audio')) {
    const broken = new Map<string, { reasons: Set<string>; fileIds: string[]; missing: boolean }>()
    for (const f of files) {
      const p = f.get('path') as string
      const mime = (f.get('mime') as string) ?? ''
      if (!mime.startsWith('audio/') && !AUDIO.test(p)) continue
      const w = workOf(f.get('holdingId') as string)
      if (!w) continue
      let reason: string | null = null
      let missing = false
      if (!existsSync(p)) {
        reason = 'file missing'
        missing = true
      } else if (statSync(p).size === 0 || Number(f.get('size')) === 0) reason = 'empty file'
      else if (f.get('durationSec') === 0) reason = 'no playable audio'
      if (!reason) continue
      const entry = broken.get(w.workId) ?? { reasons: new Set<string>(), fileIds: [], missing: true }
      entry.reasons.add(reason)
      entry.fileIds.push(f.get('id') as string)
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
      const p = f.get('path') as string
      const mime = (f.get('mime') as string) ?? ''
      if (mime.startsWith('audio/') || AUDIO.test(p) || existsSync(p)) continue
      const w = workOf(f.get('holdingId') as string)
      if (!w) continue
      gone.set(w.workId, [...(gone.get(w.workId) ?? []), f.get('id') as string])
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
    const byHash = new Map<string, File[]>()
    for (const f of files) {
      const h = f.get('contentHash') as string | null
      if (!h) continue
      byHash.set(h, [...(byHash.get(h) ?? []), f])
    }
    const dupes = [...byHash.entries()].filter(([, fs]) => fs.length > 1)
    const workIds = dupes.flatMap(([, fs]) => fs.map((f) => workOf(f.get('holdingId') as string)?.workId).filter((x): x is string => !!x))
    const names = await titles(workIds)
    for (const [hash, fs] of dupes) {
      fs.sort((a, b) => +new Date(a.get('createdAt') as Date) - +new Date(b.get('createdAt') as Date))
      const ws = [...new Set(fs.map((f) => workOf(f.get('holdingId') as string)?.workId).filter((x): x is string => !!x))]
      issues.push({
        id: `duplicate:${hash}`,
        kind: 'duplicate',
        severity: 'warning',
        title: ws.map((w) => names.get(w)).filter(Boolean).join(' / ') || path.basename(fs[0].get('path') as string),
        detail: `${fs.length} identical files: ${fs.map((f) => path.basename(f.get('path') as string)).join(', ')}`,
        workIds: ws,
        fileIds: fs.map((f) => f.get('id') as string),
        fixes: ['remove-duplicate', 'ignore']
      })
    }
  }

  if (want.has('series-gap')) {
    const links = await WorkSeries.findAll({ attributes: ['seriesId', 'position'] })
    const bySeries = new Map<string, number[]>()
    for (const l of links) {
      const n = Number.parseFloat((l.get('position') as string) ?? '')
      if (!Number.isFinite(n)) continue
      bySeries.set(l.get('seriesId') as string, [...(bySeries.get(l.get('seriesId') as string) ?? []), n])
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
