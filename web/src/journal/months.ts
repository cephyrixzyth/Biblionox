/** Months as "2026-06", worked out in UTC so no time zone can move a day. */
const parts = (month: string) => month.split('-').map(Number) as [number, number]

export const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`

export function stepMonth(month: string, by: number) {
  const [y, m] = parts(month)
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7)
}

export function monthRange(month: string) {
  const [y, m] = parts(month)
  return { from: `${month}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }
}

/** The days of a month, after a gap for each weekday before the first. Weeks start on Monday. */
export function monthDays(month: string): (string | null)[] {
  const { from, to } = monthRange(month)
  const gap = (new Date(`${from}T12:00:00Z`).getUTCDay() + 6) % 7
  return [...new Array<null>(gap).fill(null), ...Array.from({ length: Number(to.slice(8)) }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)]
}

export const monthTitle = (month: string) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** Monday is 0. 5 January 2026 was a Monday. */
export const weekdayName = (day: number, style: 'long' | 'short' = 'long') => new Date(Date.UTC(2026, 0, 5 + day, 12)).toLocaleDateString(undefined, { weekday: style, timeZone: 'UTC' })

export const hourName = (hour: number) => new Date(Date.UTC(2026, 0, 5, hour)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
