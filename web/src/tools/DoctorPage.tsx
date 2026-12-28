import { api } from './api'
import { s, type ToolsKey } from './strings'
import { RequireSignIn, useLoad } from './ui'
import { currentLocale } from '../i18n'

export interface DoctorCheck {
  group: 'server' | 'database' | 'folders' | 'tools' | 'connections' | 'jobs' | 'internet'
  name: string
  status: 'ok' | 'warn' | 'fail' | 'info'
  detail: string
  fix?: string
}

const GROUPS: DoctorCheck['group'][] = ['server', 'database', 'folders', 'tools', 'connections', 'jobs', 'internet']
const MARK: Record<DoctorCheck['status'], string> = { ok: '✓', warn: '!', fail: '✕', info: 'i' }

/** Checks the server's surroundings: database, folders, ffmpeg and friends, download clients, jobs. */
export function DoctorPage() {
  const { data, error, reload } = useLoad(() => api<{ checks: DoctorCheck[]; at: string }>(`/admin/doctor?lang=${encodeURIComponent(currentLocale())}`))
  const problems = data?.checks.filter((c) => c.status === 'fail' || c.status === 'warn').length ?? 0
  return (
    <RequireSignIn>
      <p className="tools-help">{s('doctor.help')}</p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>{s('doctor.checking')}</p>}
      {data && (
        <>
          <p className="doctor-summary">
            {problems ? s('doctor.problems', { count: problems }) : s('doctor.allGood')}{' '}
            <button onClick={reload}>{s('doctor.again')}</button>
          </p>
          {GROUPS.map((g) => {
            const checks = data.checks.filter((c) => c.group === g)
            if (!checks.length) return null
            return (
              <section key={g} className="doctor-group">
                <h2>{s(`doctor.group.${g}` as ToolsKey)}</h2>
                <ul>
                  {checks.map((c, i) => (
                    <li key={i} className={`doctor-check doctor-${c.status}`}>
                      <span className="doctor-mark" aria-label={s(`doctor.status.${c.status}` as ToolsKey)}>
                        {MARK[c.status]}
                      </span>
                      <div>
                        <strong>{c.name}</strong>
                        <div className="tools-muted">{c.detail}</div>
                        {c.fix && <div className="doctor-fix">{c.fix}</div>}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </>
      )}
    </RequireSignIn>
  )
}
