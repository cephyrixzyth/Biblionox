import express, { type Router } from 'express'
import { requireUser } from '../auth/index.js'
import { BACKUP_CHECK_JOB, BACKUP_JOB, backupDir, backupPath, backupSettings, backupsSupported, deleteBackup, downloadCode, listBackups, nextBackupAt, saveBackupSettings, takeDownload } from '../housekeeping/backup.js'
import { User } from '../model/index.js'
import type { V2Services } from './v2.js'
import { adminOnly, wrap } from './util.js'

/** /api/v2/admin/backups: making, checking, downloading and deleting backups. For admins. */
export function backupsRouter(services: V2Services): Router {
  const r = express.Router()
  const guard = [express.json({ limit: '10kb' }), requireUser, adminOnly]
  const queue = () => {
    if (!services.queue) throw new Error('The job queue is not running')
    return services.queue
  }
  const db = () => User.sequelize!

  const overview = async () => {
    const settings = await backupSettings()
    return {
      supported: backupsSupported(db()),
      database: db().getDialect(),
      folder: backupDir(),
      settings,
      next: nextBackupAt(settings),
      backups: await listBackups()
    }
  }

  r.get('/admin/backups', ...guard, wrap(async (_req, res) => res.json(await overview())))

  r.post(
    '/admin/backups',
    ...guard,
    wrap(async (req, res) => {
      if (!backupsSupported(db())) throw new Error(`Biblionox can only back up a SQLite database. Use the backup tools of ${db().getDialect()}.`)
      const job = await queue().enqueue(BACKUP_JOB, { by: req.user!.get('username') })
      res.status(202).json({ jobId: job.get('id') })
    })
  )

  r.put(
    '/admin/backups/settings',
    ...guard,
    wrap(async (req, res) => {
      await saveBackupSettings(req.body, services.queue)
      res.json(await overview())
    })
  )

  r.post(
    '/admin/backups/:name/check',
    ...guard,
    wrap(async (req, res) => {
      const name = String(req.params.name)
      backupPath(name)
      res.locals.activity = name
      res.status(202).json({ jobId: (await queue().enqueue(BACKUP_CHECK_JOB, { name })).get('id') })
    })
  )

  // The address to download a backup from: works once, for a minute.
  r.post(
    '/admin/backups/:name/link',
    ...guard,
    wrap(async (req, res) => {
      const name = String(req.params.name)
      const code = await downloadCode(name, req.user!.get('id') as string)
      res.locals.activity = name
      res.json({ url: `/api/v2/backup-download/${code}` })
    })
  )

  r.get(
    '/backup-download/:code',
    wrap(async (req, res) => {
      const link = takeDownload(String(req.params.code))
      const user = link ? await User.findByPk(link.userId) : null
      if (!link || !user || user.get('disabled') || user.get('role') !== 'admin') return void res.status(404).json({ error: 'That link was used or is too old. Download the backup again.' })
      res.setHeader('Cache-Control', 'no-store')
      await new Promise<void>((resolve, reject) => {
        res.download(backupPath(link.name), link.name, { cacheControl: false, dotfiles: 'allow' }, (err) => (err && !res.headersSent ? reject(err) : resolve()))
      })
    })
  )

  r.delete(
    '/admin/backups/:name',
    ...guard,
    wrap(async (req, res) => {
      const name = String(req.params.name)
      await deleteBackup(name)
      res.locals.activity = name
      res.status(204).end()
    })
  )

  return r
}
