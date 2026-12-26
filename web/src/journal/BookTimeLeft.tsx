import { formatDate, t } from '../i18n'
import { timeLeftText, useEstimates } from '../lib/timeLeft'
import './timeLeft.css'

/** On the book page: what is left of a copy that is under way, and when it is likely to be done. */
export function BookTimeLeft({ workId, holdingId }: { workId: string; holdingId: string }) {
  const estimate = useEstimates(workId)[holdingId]
  if (!estimate || estimate.finished || !(estimate.fraction > 0)) return null
  const left = timeLeftText(estimate.secondsLeft)
  if (!left) return null
  let by: string | null = null
  if (estimate.finishInDays != null) {
    const date = new Date()
    date.setDate(date.getDate() + estimate.finishInDays)
    by = formatDate(date, { weekday: 'short', month: 'short', day: 'numeric' })
  }
  return (
    <p className="muted time-left">
      {by ? t('timeLeft.withDate', { left, date: by }) : left}
    </p>
  )
}
