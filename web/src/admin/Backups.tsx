import { useState } from 'react'
import { confirmRemove } from '../components/ask'
import { t, type StringKey } from '../i18n'
import { api, waitForJob } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'
import './backups.css'

const SCHEDULES = ['off', 'daily', 'weekly'] as const
interface Settings {
  schedule: (typeof SCHEDULES)[number]
  hour: number
  keep: number
}
interface Check {
  ok: boolean
  problem: string | null
  accounts: number
  books: number
  covers: number
}
interface Overview {
  supported: boolean
  database: string
  folder: string
  settings: Settings
  next: string | null
  backups: { name: string; size: number; at: string }[]
}

/** The tool that comes with each database server, for when Biblionox can't make the backup itself. */
const TOOLS: Record<string, string> = { postgres: 'pg_dump', mysql: 'mysqldump', mariadb: 'mariadb-dump', mssql: 'BACKUP DATABASE' }

function sizeText(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let n = bytes
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(n < 10 && i ? 1 : 0)} ${units[i]}`
}

const hourText = (hour: number) => new Date(2000, 0, 1, hour).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** Backups the server makes itself: now or on a schedule, with a list to check, download and delete. */
export function Backups() {
  const loaded = useLoad(() => api<Overview>('/admin/backups'))
  const [saved, setSaved] = useState<Overview | null>(null)
  const [checks, setChecks] = useState<Record<string, Check>>({})
  const action = useAction()
  const data = saved ?? loaded.data

  const refresh = async () => setSaved(await api<Overview>('/admin/backups'))
  const save = (change: Partial<Settings>) =>
    void action.run(async () => {
      setSaved(await api<Overview>('/admin/backups/settings', 'PUT', change))
      return t('admin.saved')
    })
  const finished = async (jobId: string) => {
    const job = await waitForJob<{ name?: string; check?: Check }>(jobId)
    if (job.status === 'failed' || job.status === 'cancelled') throw new Error(job.error ?? job.status)
    return job.status === 'done' ? job.state : null
  }

  if (loaded.error) return <Section title={t('admin.backups')}><p role="alert">{loaded.error}</p></Section>
  if (!data) return null
  if (!data.supported) {
    return (
      <Section title={t('admin.backups')}>
        <p>{t('admin.backupsOtherDatabase', { database: data.database, tool: TOOLS[data.database] ?? '' })}</p>
      </Section>
    )
  }
  return (
    <Section title={t('admin.backups')}>
      <p className="muted">{t('admin.backupsHelp')}</p>
      <p className="muted">
        {t('admin.backupsFolder')} <code>{data.folder}</code>
      </p>
      <div className="backup-settings">
        <label>
          {t('admin.backupsSchedule')}
          <select value={data.settings.schedule} disabled={action.busy} onChange={(e) => save({ schedule: e.target.value as Settings['schedule'] })}>
            {SCHEDULES.map((x) => (
              <option key={x} value={x}>
                {t(`admin.backupsSchedule.${x}` as StringKey)}
              </option>
            ))}
          </select>
        </label>
        {data.settings.schedule !== 'off' && (
          <label>
            {t('admin.backupsHour')}
            <select value={data.settings.hour} disabled={action.busy} onChange={(e) => save({ hour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {hourText(h)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t('admin.backupsKeep')}
          <input
            key={data.settings.keep}
            type="number"
            min={1}
            max={100}
            defaultValue={data.settings.keep}
            onBlur={(e) => {
              if (e.target.value && Number(e.target.value) !== data.settings.keep) save({ keep: Number(e.target.value) })
            }}
          />
        </label>
      </div>
      {data.next && <p className="muted">{t('admin.backupsNext', { when: new Date(data.next).toLocaleString() })}</p>}
      <button
        className="primary backup-now"
        disabled={action.busy}
        onClick={() =>
          void action.run(async () => {
            const state = await finished((await api<{ jobId: string }>('/admin/backups', 'POST')).jobId)
            await refresh()
            if (!state) return t('admin.backupsStillGoing')
            if (state.name && state.check) setChecks((c) => ({ ...c, [state.name!]: state.check! }))
            return t('admin.backupsMade')
          })
        }
      >
        {t('admin.backupsNow')}
      </button>
      {action.busy && <p role="status">{t('admin.backupsWorking')}</p>}
      <Notice message={action.message} />
      {!data.backups.length && <p>{t('admin.backupsNone')}</p>}
      <ul className="admin-list backup-list">
        {data.backups.map((b) => {
          const check = checks[b.name]
          return (
            <li key={b.name}>
              <div>
                <strong>{new Date(b.at).toLocaleString()}</strong> <span className="muted">{sizeText(b.size)}</span>
                <div className="muted">
                  <code>{b.name}</code>
                </div>
                {check && (
                  <p role="status" className={check.ok ? 'backup-ok' : 'backup-bad'}>
                    {check.ok
                      ? t('admin.backupsGood', { accounts: check.accounts.toLocaleString(), books: check.books.toLocaleString(), covers: check.covers.toLocaleString() })
                      : t('admin.backupsBad', { problem: check.problem ?? '' })}
                  </p>
                )}
              </div>
              <div className="row">
                <button
                  disabled={action.busy}
                  aria-label={t('admin.backupsCheckOf', { name: b.name })}
                  onClick={() =>
                    void action.run(async () => {
                      const state = await finished((await api<{ jobId: string }>(`/admin/backups/${b.name}/check`, 'POST')).jobId)
                      if (!state?.check) return t('admin.backupsStillGoing')
                      setChecks((c) => ({ ...c, [b.name]: state.check! }))
                    })
                  }
                >
                  {t('admin.backupsCheck')}
                </button>
                <button
                  disabled={action.busy}
                  aria-label={t('admin.backupsDownloadOf', { name: b.name })}
                  onClick={() =>
                    void action.run(async () => {
                      // The browser fetches it itself, so even a very big one goes straight to disk.
                      const { url } = await api<{ url: string }>(`/admin/backups/${b.name}/link`, 'POST')
                      window.location.assign(url)
                    })
                  }
                >
                  {t('admin.backupsDownload')}
                </button>
                <button
                  className="danger"
                  disabled={action.busy}
                  aria-label={t('admin.backupsDeleteOf', { name: b.name })}
                  onClick={async () => {
                    if (!(await confirmRemove(t('admin.backupsDeleteConfirm', { name: b.name }), t('common.delete')))) return
                    void action.run(async () => {
                      await api(`/admin/backups/${b.name}`, 'DELETE')
                      await refresh()
                    })
                  }}
                >
                  {t('common.delete')}
                </button>
              </div>
            </li>
          )
        })}
      </ul>
      <p className="muted">{t('admin.backupsRestore')}</p>
    </Section>
  )
}
