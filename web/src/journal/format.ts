import { t } from '../i18n'

/** "2 h 5 min", "12 min" or "under a minute". */
export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return t('journal.underMinute')
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (!h) return t('journal.minutes', { m: String(m) })
  return m ? t('journal.hoursMinutes', { h: String(h), m: String(m) }) : t('journal.hours', { h: String(h) })
}

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

export const shortDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '')

export const monthName = (month: number) => new Date(Date.UTC(2000, month - 1, 15)).toLocaleDateString(undefined, { month: 'long', timeZone: 'UTC' })

/** "4.5" for screen readers and labels. */
export const starsText = (rating: number) => String(Math.round(rating * 100) / 100)
