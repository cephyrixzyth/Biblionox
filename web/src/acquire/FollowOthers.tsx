import { api } from '../tools/api'
import { Notice, useAction } from '../tools/ui'
import { a, type AcquireKey } from './strings'
import './follow-others.css'

export interface OtherListing {
  key: string
  title: string
  authors: string[]
  reason: 'companion' | 'bundle' | 'adaptation' | 'language' | 'duplicate' | 'edition'
}

/** What a follow set aside instead of wanting, each with why and a way to want it anyway. */
export function FollowOthers({ followId, name, others, onWanted }: { followId: string; name: string; others: OtherListing[]; onWanted: () => void }) {
  const action = useAction()
  if (!others.length) return null
  return (
    <details className="follow-others">
      <summary aria-label={a('wanted.otherFor', { count: others.length, name })}>{a('wanted.other', { count: others.length })}</summary>
      <ul className="tools-list">
        {others.map((o) => (
          <li key={o.key} className="tools-item">
            <div>
              <strong>{o.title}</strong>
              <div className="tools-muted">{a(`wanted.otherReason.${o.reason}` as AcquireKey)}</div>
            </div>
            <button
              disabled={action.busy}
              aria-label={a(o.reason === 'edition' ? 'wanted.followTooFor' : 'wanted.wantAnywayFor', { title: o.title })}
              onClick={() =>
                action.run(async () => {
                  await api(`/acquisition/follows/${followId}/others/want`, 'POST', { key: o.key })
                  onWanted()
                  return a(o.reason === 'edition' ? 'wanted.followAdded' : 'wanted.wantedAnyway', { title: o.title, name: o.title })
                })
              }
            >
              {a(o.reason === 'edition' ? 'wanted.followToo' : 'wanted.wantAnyway')}
            </button>
          </li>
        ))}
      </ul>
      <Notice message={action.message} />
    </details>
  )
}
