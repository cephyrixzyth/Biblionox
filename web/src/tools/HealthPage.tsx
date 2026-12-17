import { useState } from 'react'
import { href } from '../router'
import { api } from './api'
import { s, type ToolsKey } from './strings'
import { Notice, RequireSignIn, useAction, useLoad } from './ui'

interface Issue {
  id: string
  kind: string
  severity: 'info' | 'warning' | 'error'
  title: string
  detail: string
  fixes: string[]
}

const KINDS = ['missing-metadata', 'small-cover', 'broken-audio', 'missing-file', 'duplicate', 'series-gap'] as const

export function HealthPage() {
  const [kind, setKind] = useState<string | null>(null)
  const { data, error, reload } = useLoad(() => api<{ counts: Record<string, number>; issues: Issue[] }>('/health'))
  const action = useAction()
  const issues = (data?.issues ?? []).filter((i) => !kind || i.kind === kind)

  return (
    <RequireSignIn>
      <div className="tools-chips" role="group" aria-label={s('health.title')}>
        <button aria-pressed={kind === null} onClick={() => setKind(null)}>
          {s('health.all')} ({data?.issues.length ?? 0})
        </button>
        {KINDS.map((k) => (
          <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
            {s(`health.kind.${k}` as ToolsKey)} ({data?.counts[k] ?? 0})
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      <Notice message={action.message} />
      {data && !issues.length && <p>{s('health.clean')}</p>}
      <ul className="tools-list">
        {issues.map((i) => (
          <li key={i.id} className={`tools-issue tools-${i.severity}`}>
            <div>
              <strong>{i.title}</strong>
              <span className="tools-muted"> · {s(`health.kind.${i.kind}` as ToolsKey)}</span>
              <div>{i.detail}</div>
            </div>
            <div className="tools-actions">
              {i.kind === 'duplicate' && <a href={href.page('duplicates')}>{s('health.reviewDuplicates')}</a>}
              {i.fixes.map((f) => (
                <button
                  key={f}
                  disabled={action.busy}
                  onClick={() =>
                    action.run(async () => {
                      const r = await api<{ message: string }>('/health/fix', 'POST', { issueId: i.id, fix: f })
                      reload()
                      return r.message
                    })
                  }
                >
                  {s(`health.fix.${f}` as ToolsKey)}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </RequireSignIn>
  )
}
