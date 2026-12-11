/** Visible text for the comics and manga source pages. */
import { catalogue, currentLocale, formatDate } from '../i18n'
import en from '../i18n/locales/en/comics.json'

export type ComicsKey = keyof typeof en

export const c = catalogue<ComicsKey>('comics', en)

export const when = (d: string | null) => (d ? formatDate(d, { dateStyle: 'medium', timeStyle: 'short' }) : '')
export const day = (d: string | null) => (d ? formatDate(d, { weekday: 'short', month: 'short', day: 'numeric' }) : '')
/** Weekday names in the interface language, plural where the language has one ("Fridays"). */
const weekday = (n: number) => {
  // 2023-01-01 was a Sunday.
  const name = formatDate(new Date(2023, 0, 1 + n), { weekday: 'long' })
  return currentLocale().startsWith('en') ? `${name}s` : name
}

export interface RadarJson {
  state: 'expected' | 'due' | 'late' | 'stopped' | 'unknown'
  expectedAt: string | null
  intervalDays: number | null
  usualWeekday: number | null
}

/** "Next chapter ~Fri, Dec 11 · usually Fridays", or the radar's state in words. */
export function radarText(r: RadarJson | null | undefined): string {
  if (!r) return ''
  if (r.state === 'due') return c('radar.due')
  if (r.state === 'late') return c('radar.late')
  if (r.state === 'stopped') return c('radar.stopped')
  if (r.state !== 'expected' || !r.expectedAt) return ''
  const extra = r.usualWeekday !== null ? c('radar.usually', { weekday: weekday(r.usualWeekday) }) : r.intervalDays ? c('radar.every', { days: r.intervalDays }) : ''
  return `${c('radar.expected', { day: day(r.expectedAt) })}${extra ? ` · ${extra}` : ''}`
}

export const splitList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
