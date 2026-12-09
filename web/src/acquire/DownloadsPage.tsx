import { api } from '../tools/api'
import { Notice, RequireSignIn, useAction, useLoad } from '../tools/ui'
import { a, when, type AcquireKey } from './strings'

interface Check {
  name: string
  ok: boolean | null
  detail: string
}

interface DownloadRow {
  id: string
  title: string
  format: string
  protocol: string
  status: string
  progress: number
  error: string | null
  report: { checks?: Check[]; method?: string; folder?: string } | null
  origin: string
  createdAt: string
}

export function DownloadsPage() {
  const { data, error, reload } = useLoad(() => api<{ downloads: DownloadRow[] }>('/acquisition/downloads'))
  const action = useAction()
  return (
    <RequireSignIn>
      {error && <p role="alert">{error}</p>}
      <Notice message={action.message} />
      {data && !data.downloads.length && <p>{a('downloads.empty')}</p>}
      <ul className="tools-list">
        {(data?.downloads ?? []).map((d) => (
          <li key={d.id} className={d.status === 'failed' ? 'tools-error' : undefined}>
            <div className="tools-item">
              <div>
                <strong>{d.title}</strong>
                <div className="tools-muted">
                  {a(`downloads.status.${d.status}` as AcquireKey)}
                  {d.status === 'downloading' ? ` ${Math.round(d.progress * 100)}%` : ''} · {a(`format.${d.format}` as AcquireKey)} · {d.protocol} · {when(d.createdAt)}
                </div>
                {d.error && <div>{d.error}</div>}
                {d.report?.folder && <div className="tools-muted">{a('downloads.filed', { folder: d.report.folder, method: a(`downloads.method.${d.report.method ?? 'copy'}` as AcquireKey) })}</div>}
              </div>
              <div className="tools-actions">
                {d.status === 'failed' && (
                  <button disabled={action.busy} onClick={() => action.run(async () => void (await api(`/acquisition/downloads/${d.id}/import`, 'POST', {}), reload()))}>
                    {a('downloads.retryImport')}
                  </button>
                )}
                {['sent', 'downloading', 'completed', 'failed'].includes(d.status) && (
                  <button disabled={action.busy} onClick={() => action.run(async () => void (await api(`/acquisition/downloads/${d.id}?blocklist=1`, 'DELETE'), reload()))}>
                    {a('downloads.removeBlock')}
                  </button>
                )}
              </div>
            </div>
            {d.report?.checks?.length ? (
              <details>
                <summary>{a('downloads.checks')}</summary>
                <ul>
                  {d.report.checks.map((c) => (
                    <li key={c.name}>
                      {c.name}: {a(c.ok === true ? 'downloads.check.ok' : c.ok === false ? 'downloads.check.failed' : 'downloads.check.skipped')} · {c.detail}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
    </RequireSignIn>
  )
}
