import express, { type Router } from 'express'
import path from 'node:path'
import { Op } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { activity } from '../activity/log.js'
import { exclusions, findDuplicatePeople, findDuplicates, mergeNames, mergeWorks, removeCopies, trashDays } from '../housekeeping/duplicates.js'
import { applyHealthFix, healthReport, HEALTH_KINDS, unignore, type HealthFix, type HealthKind } from '../housekeeping/health.js'
import { acceptInboxItem, INBOX_SCAN_JOB, INBOX_SETTING, inboxFolder, inboxJson, matchInboxItem, rejectInboxItem } from '../housekeeping/inbox.js'
import { batchJson, planRename, undoHistory, undoLatest } from '../housekeeping/rename.js'
import { storageUsed } from '../housekeeping/storage.js'
import { DEFAULT_TEMPLATE, TEMPLATE_TOKENS } from '../housekeeping/template.js'
import { CALIBRE_IMPORT_JOB, RENAME_APPLY_JOB } from '../housekeeping/jobs.js'
import { writeOpfForWork } from '../importers/calibre.js'
import { providerOrder } from '../library/providers.js'
import { Edition, HealthIgnore, Holding, InboxItem, Job, Library, LibraryExclusion, Setting, Work } from '../model/index.js'
import type { V2Services } from './v2.js'
import { adminOnly, wrap } from './util.js'

const sequelize = () => Work.sequelize!

/** Admin tools for tidying the library: inbox, rename and undo, health, calibre. */
export function housekeepingRouter(services: V2Services): Router {
  const r = express.Router()
  const guard = [express.json({ limit: '5mb' }), requireUser, adminOnly]
  const queue = () => {
    if (!services.queue) throw new Error('Job queue is not running')
    return services.queue
  }

  // One job with its saved state, so the app can show what an import or rename did.
  r.get(
    '/jobs/:id',
    ...guard,
    wrap(async (req, res) => {
      const j = await Job.findByPk(String(req.params.id))
      if (!j) return void res.status(404).json({ error: 'Not found' })
      res.json({ id: j.get('id'), type: j.get('type'), status: j.get('status'), progress: j.get('progress'), error: j.get('error'), state: j.get('state'), finishedAt: j.get('finishedAt') })
    })
  )

  // Inbox
  r.get(
    '/inbox',
    ...guard,
    wrap(async (req, res) => {
      const status = typeof req.query.status === 'string' ? req.query.status : 'new'
      const items = await InboxItem.findAll({ where: { status }, order: [['createdAt', 'ASC']], limit: 500 })
      res.json({ folder: await inboxFolder(), items: items.map(inboxJson) })
    })
  )
  r.put(
    '/inbox/folder',
    ...guard,
    wrap(async (req, res) => {
      const folder = String(req.body?.folder ?? '').trim()
      if (folder && !path.isAbsolute(folder)) throw new Error('Use a full folder path')
      await Setting.upsert({ key: INBOX_SETTING, value: folder })
      res.json({ folder: folder || null })
    })
  )
  r.post(
    '/inbox/scan',
    ...guard,
    wrap(async (_req, res) => {
      res.status(202).json({ jobId: (await queue().enqueue(INBOX_SCAN_JOB, {})).get('id') })
    })
  )
  r.get(
    '/inbox/:id',
    ...guard,
    wrap(async (req, res) => {
      const item = await InboxItem.findByPk(String(req.params.id))
      if (!item) return void res.status(404).json({ error: 'Not found' })
      const libraries = await Library.findAll({ order: [['name', 'ASC']] })
      res.json({
        item: inboxJson(item),
        libraries: libraries.map((l) => ({ id: l.get('id'), name: l.get('name'), type: l.get('type'), template: (l.get('settings') as { template?: string })?.template ?? DEFAULT_TEMPLATE }))
      })
    })
  )
  r.post(
    '/inbox/:id/match',
    ...guard,
    wrap(async (req, res) => {
      if (!services.plugins) throw new Error('Plugins are not available')
      await matchInboxItem(services.plugins, String(req.params.id), providerOrder())
      res.json(inboxJson((await InboxItem.findByPk(String(req.params.id)))!))
    })
  )
  r.post(
    '/inbox/:id/accept',
    ...guard,
    wrap(async (req, res) => {
      res.json(await acceptInboxItem(sequelize(), String(req.params.id), req.body ?? {}))
    })
  )
  r.post(
    '/inbox/:id/reject',
    ...guard,
    wrap(async (req, res) => {
      res.json(inboxJson(await rejectInboxItem(String(req.params.id))))
    })
  )

  // Rename and refile
  r.get(
    '/rename/template',
    ...guard,
    wrap(async (_req, res) => {
      const libraries = await Library.findAll({ order: [['name', 'ASC']] })
      res.json({
        default: DEFAULT_TEMPLATE,
        tokens: TEMPLATE_TOKENS,
        libraries: libraries.map((l) => ({ id: l.get('id'), name: l.get('name'), type: l.get('type'), template: (l.get('settings') as { template?: string })?.template ?? DEFAULT_TEMPLATE }))
      })
    })
  )
  r.post(
    '/rename/preview',
    ...guard,
    wrap(async (req, res) => {
      const plan = await planRename(req.body ?? {})
      const limit = Math.min(Number(req.body?.limit ?? 1000), 20000)
      res.json({ ...plan, total: plan.moves.length, moves: plan.moves.slice(0, limit) })
    })
  )
  r.post(
    '/rename/apply',
    ...guard,
    wrap(async (req, res) => {
      const { libraryId, workIds, template } = req.body ?? {}
      // Check the template and scope now, so a mistake is reported here rather than in the job log.
      await planRename({ libraryId, workIds, template })
      const job = await queue().enqueue(RENAME_APPLY_JOB, { libraryId, workIds, template })
      if (libraryId && template) {
        const lib = await Library.findByPk(libraryId)
        if (lib) {
          lib.set('settings', { ...((lib.get('settings') as object) ?? {}), template })
          await lib.save()
        }
      }
      res.status(202).json({ jobId: job.get('id') })
    })
  )
  r.get(
    '/rename/history',
    ...guard,
    wrap(async (_req, res) => {
      res.json({ batches: (await undoHistory()).map(batchJson) })
    })
  )
  r.post(
    '/rename/undo',
    ...guard,
    wrap(async (req, res) => {
      res.json(batchJson(await undoLatest(sequelize(), req.body?.batchId)))
    })
  )

  r.get('/storage', ...guard, wrap(async (_req, res) => void res.json(await storageUsed(sequelize()))))

  // Health
  r.get(
    '/health',
    ...guard,
    wrap(async (req, res) => {
      const kinds = typeof req.query.kinds === 'string' ? (req.query.kinds.split(',').filter((k) => (HEALTH_KINDS as readonly string[]).includes(k)) as HealthKind[]) : undefined
      const issues = await healthReport(kinds)
      const counts = Object.fromEntries(HEALTH_KINDS.map((k) => [k, issues.filter((i) => i.kind === k).length]))
      res.json({ counts, issues: issues.slice(0, 2000) })
    })
  )
  r.post(
    '/health/fix',
    ...guard,
    wrap(async (req, res) => {
      const { issueId, fix } = (req.body ?? {}) as { issueId?: string; fix?: HealthFix }
      if (!issueId || !fix) throw new Error('issueId and fix are needed')
      const kind = issueId.split(':')[0] as HealthKind
      const issue = (await healthReport([kind])).find((i) => i.id === issueId)
      if (!issue) return void res.status(404).json({ error: 'That issue is gone already' })
      res.json(await applyHealthFix(issue, fix, services.queue))
    })
  )
  r.delete(
    '/health/ignored/:issue',
    ...guard,
    wrap(async (req, res) => {
      await unignore(String(req.params.issue))
      res.status(204).end()
    })
  )

  // Duplicates
  r.get(
    '/duplicates',
    ...guard,
    wrap(async (_req, res) => {
      const groups = await findDuplicates()
      res.json({ groups: groups.slice(0, 1000), total: groups.length, hidden: await LibraryExclusion.count(), trashDays: trashDays() })
    })
  )
  r.post(
    '/duplicates/merge',
    ...guard,
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { keep?: string; workIds?: unknown; removeHoldingIds?: unknown; deleteFiles?: boolean }
      const keep = typeof body.keep === 'string' ? body.keep : ''
      const workIds = Array.isArray(body.workIds) ? body.workIds.filter((x): x is string => typeof x === 'string') : []
      const remove = Array.isArray(body.removeHoldingIds) ? body.removeHoldingIds.filter((x): x is string => typeof x === 'string') : []
      if (!keep) throw new Error('Choose the book to keep')
      const all = [...new Set([keep, ...workIds])]
      // Only copies of these books can be removed here.
      const owned = new Set(
        (await Holding.findAll({ attributes: ['id'], include: [{ model: Edition, as: 'edition', attributes: [], where: { workId: { [Op.in]: all } } }] })).map((h) => h.get('id') as string)
      )
      const stray = remove.find((id) => !owned.has(id))
      if (stray) throw new Error('A copy to remove is not one of these books')
      if (remove.length && remove.length >= owned.size) throw new Error('Keep at least one copy')
      const { merged } = await mergeWorks(sequelize(), keep, all)
      const gone = await removeCopies(sequelize(), remove, { deleteFiles: body.deleteFiles === true })
      const parts = [merged ? `Merged ${merged + 1} books into one` : null]
      if (gone.removed) parts.push(`removed ${gone.removed} cop${gone.removed === 1 ? 'y' : 'ies'}`)
      if (gone.trashed) parts.push(`moved ${gone.trashed} file${gone.trashed === 1 ? '' : 's'} to the library's trash folder`)
      else if (gone.hidden) parts.push('the files stay on disk and scans will skip them')
      const text = parts.filter(Boolean).join(', ') || 'Nothing to change'
      res.locals.activity = text.charAt(0).toUpperCase() + text.slice(1)
      res.json({ message: res.locals.activity, workId: keep, problems: gone.problems })
    })
  )
  r.get(
    '/duplicates/names',
    ...guard,
    wrap(async (_req, res) => {
      res.json(await findDuplicatePeople())
    })
  )
  r.post(
    '/duplicates/names/merge',
    ...guard,
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { kind?: string; keep?: string; ids?: unknown }
      if (body.kind !== 'contributor' && body.kind !== 'series') throw new Error('kind must be contributor or series')
      if (typeof body.keep !== 'string' || !body.keep) throw new Error('Choose the one to keep')
      const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string') : []
      const { merged } = await mergeNames(sequelize(), body.kind, body.keep, ids)
      res.locals.activity = merged ? `Merged ${merged + 1} spellings into one` : 'Nothing to merge'
      res.json({ message: res.locals.activity })
    })
  )
  r.post(
    '/duplicates/ignore',
    ...guard,
    wrap(async (req, res) => {
      const id = String(req.body?.id ?? '')
      if (!id.startsWith('duplicate:') && !id.startsWith('duplicate-name:')) throw new Error('Not a duplicate group')
      await HealthIgnore.findOrCreate({ where: { issue: id }, defaults: { issue: id } })
      res.json({ message: 'Marked as not duplicates' })
    })
  )
  r.get(
    '/duplicates/hidden',
    ...guard,
    wrap(async (_req, res) => {
      res.json({ files: await exclusions() })
    })
  )
  r.delete(
    '/duplicates/hidden/:pathHash',
    ...guard,
    wrap(async (req, res) => {
      await LibraryExclusion.destroy({ where: { pathHash: String(req.params.pathHash) } })
      res.status(204).end()
    })
  )

  // Activity: who changed what, for the whole library or one book.
  r.get(
    '/activity',
    ...guard,
    wrap(async (req, res) => {
      const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? new Date(req.query.before) : undefined
      res.json({ events: await activity({ before, limit: Number(req.query.limit) || 100 }) })
    })
  )
  r.get(
    '/works/:id/activity',
    ...guard,
    wrap(async (req, res) => {
      res.json({ events: await activity({ workId: String(req.params.id), limit: 200 }) })
    })
  )

  // Calibre
  r.post(
    '/calibre/import',
    ...guard,
    wrap(async (req, res) => {
      const { folder, libraryId } = (req.body ?? {}) as { folder?: string; libraryId?: string }
      if (!folder || !path.isAbsolute(folder)) throw new Error('Give the full path of the calibre library folder')
      if (!libraryId || !(await Library.findByPk(libraryId))) throw new Error('Choose a library')
      res.status(202).json({ jobId: (await queue().enqueue(CALIBRE_IMPORT_JOB, { folder, libraryId })).get('id') })
    })
  )
  r.post(
    '/works/:id/opf',
    ...guard,
    wrap(async (req, res) => {
      res.json({ written: await writeOpfForWork(String(req.params.id), providerOrder()) })
    })
  )
  r.post(
    '/opf/write',
    ...guard,
    wrap(async (req, res) => {
      const ids = (req.body?.workIds as string[]) ?? []
      if (!ids.length) throw new Error('No books chosen')
      const works = await Work.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id'] })
      let written = 0
      for (const w of works) written += (await writeOpfForWork(w.get('id') as string, providerOrder())).length
      res.json({ written })
    })
  )

  return r
}
