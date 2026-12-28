import type { FinishPlan } from '@biblionox/api-client'
import { trk } from '../lib/trackingText'
import './tracking.css'

/** The day a book should be finished by, and what that asks of each day. */
export function FinishBy({ finishBy, plan, onChange }: { finishBy: string | null; plan: FinishPlan | null; onChange: (day: string | null) => void }) {
  const days = plan ? trk('by.days', { count: plan.days }) : ''
  return (
    <div className="finish-by">
      <label>
        {trk('by.label')} <input type="date" value={finishBy ?? ''} onChange={(e) => onChange(e.target.value || null)} />
      </label>
      {finishBy && (
        <button type="button" className="link" onClick={() => onChange(null)}>
          {trk('by.clear')}
        </button>
      )}
      {finishBy && plan && (
        <p className="muted" aria-live="polite">
          {plan.percentLeft === 0
            ? trk('by.done')
            : plan.days === 0
              ? trk('by.passed', { percent: plan.percentLeft })
              : plan.pagesPerDay
                ? trk('by.pages', { count: plan.pagesPerDay, days })
                : trk('by.percent', { percent: plan.percentPerDay, days })}
        </p>
      )}
    </div>
  )
}
