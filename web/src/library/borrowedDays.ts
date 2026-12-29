/** How many days from today a due date is, by the person's own calendar; below 0 is late. */
export function daysUntil(dueOn: string, now = new Date()): number {
  const [y, m, d] = dueOn.split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000)
}

/** A date some days from today, as a date field takes it. */
export function dayFromNow(days: number, now = new Date()): string {
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + days)).toISOString().slice(0, 10)
}
