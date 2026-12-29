import { normalise } from './release.js'

/** Reads which issue of a magazine a release name stands for. */

/** Month names by language, first to last. Three letters are enough where they tell the months apart. */
const MONTH_NAMES = [
  ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'],
  ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'],
  ['januar', 'februar', 'marz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'],
  ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'],
  ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
  ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'],
  ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december']
]
const MONTHS = new Map(MONTH_NAMES.flatMap((names) => names.map((n, i) => [n, i + 1] as const)))
MONTHS.set('sept', 9)
const SEASONS = new Map([['spring', 3], ['summer', 6], ['autumn', 9], ['fall', 9], ['winter', 12]])

const M = `(${[...MONTHS.keys()].sort((a, b) => b.length - a.length).join('|')})`
const S = `(${[...SEASONS.keys()].join('|')})`
const Y = '((?:19|20)\\d{2})'
const D = '(0?[1-9]|[12]\\d|3[01])'
const TH = '(?:st|nd|rd|th)?'

/** Words that may stand between a magazine's name and its date without making it another magazine. */
const FILLER = new Set(['magazine', 'issue', 'no', 'nr', 'num', 'number', 'vol', 'volume', 'weekly', 'monthly', 'the', 'of', 'and'])
/** Several issues at once, or something other than the regular issue. */
const NOT_ONE = /\b(pack|collection|complete|bundle|full year|specials?|annual|yearbook|archive|sampler|supplement)\b/

export interface IssueName {
  /** YYYY-MM-DD, the first of the month when only the month is named. Null when only a number is. */
  date: string | null
  byDay: boolean
  label: string | null
}

const real = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCMonth() === m - 1 ? date.toISOString().slice(0, 10) : null
}

/** The date in a normalised name, where it starts, and whether it names a day. "pack" when it spans months. */
function dateIn(text: string): { at: number; date: string; byDay: boolean } | 'pack' | null {
  const find = (pattern: string) => new RegExp(`\\b${pattern}\\b`).exec(text)
  const day = (m: RegExpExecArray, y: string, mo: number, d: string) => {
    const date = real(Number(y), mo, Number(d))
    return date ? { at: m.index, date, byDay: true } : null
  }
  let m: RegExpExecArray | null
  if ((m = find(`${Y} (0[1-9]|1[0-2]) (0[1-9]|[12]\\d|3[01])`))) return day(m, m[1], Number(m[2]), m[3])
  if ((m = find(`${D} (0?[1-9]|1[0-2]|1[3-9]|2\\d|3[01]) ${Y}`))) {
    // Day first unless that can't be.
    const [a, b] = [Number(m[1]), Number(m[2])]
    if (b <= 12) return day(m, m[3], b, m[1])
    if (a <= 12) return day(m, m[3], a, m[2])
  }
  // "28 February 6 March 2026" and "14 20 March 2026" go by the day they start.
  if ((m = find(`${D}${TH} ${M} ${D}${TH} ${M} ${Y}`))) return day(m, String(Number(m[5]) - Number(MONTHS.get(m[2])! > MONTHS.get(m[4])!)), MONTHS.get(m[2])!, m[1])
  if ((m = find(`${M} ${D}${TH} ${M} ${D}${TH} ${Y}`))) return day(m, String(Number(m[5]) - Number(MONTHS.get(m[1])! > MONTHS.get(m[3])!)), MONTHS.get(m[1])!, m[2])
  if ((m = find(`${D}${TH} (?:${D}${TH} )?${M} ${Y}`))) return day(m, m[4], MONTHS.get(m[3])!, m[1])
  if ((m = find(`${M} ${D}${TH} (?:${D}${TH} )?${Y}`))) return day(m, m[4], MONTHS.get(m[1])!, m[2])
  if ((m = find(`${Y} ${M} ${D}${TH}`))) return day(m, m[1], MONTHS.get(m[2])!, m[3])
  if ((m = find(`${M} (?:${Y} )?${M} ${Y}`))) {
    const [a, b] = [MONTHS.get(m[1])!, MONTHS.get(m[3])!]
    if ((b - a + 12) % 12 > 2) return 'pack'
    return { at: m.index, date: real(Number(m[4]) - Number(a > b), a, 1)!, byDay: false }
  }
  if ((m = find(`${M} ${Y}`))) return { at: m.index, date: real(Number(m[2]), MONTHS.get(m[1])!, 1)!, byDay: false }
  if ((m = find(`${Y} ${M}`))) return { at: m.index, date: real(Number(m[1]), MONTHS.get(m[2])!, 1)!, byDay: false }
  if ((m = find(`${S} ${Y}`))) return { at: m.index, date: real(Number(m[2]), SEASONS.get(m[1])!, 1)!, byDay: false }
  if ((m = find(`${Y} ${S}`))) return { at: m.index, date: real(Number(m[1]), SEASONS.get(m[2])!, 1)!, byDay: false }
  if ((m = find(`${Y} (0[1-9]|1[0-2])`))) return { at: m.index, date: real(Number(m[1]), Number(m[2]), 1)!, byDay: false }
  return null
}

const bare = (s: string) => s.replace(/^the /, '').replace(/ magazine$/, '')

/**
 * What a release says it is, for someone who follows `publication`: one of its issues, an issue
 * of something with a longer name ("Moon Review Kids"), or null for anything else.
 */
export function readIssue(release: string, publication: string): IssueName | { other: string } | null {
  const text = normalise(
    release
      .replace(/\.(torrent|nzb)$/i, '')
      .replace(/^\s*(?:\[[^\]]*\]|\{[^}]*\})\s*/, '')
      .replace(/(#|№|\bn[°º])\s*(?=\d)/gi, ' issue ')
      .replace(/_/g, ' ')
  ).replace(/^the /, '')
  const name = bare(normalise(publication))
  if (!name || !text.startsWith(`${name} `)) return null
  const rest = text.slice(name.length + 1)
  if (NOT_ONE.test(rest)) return null
  const found = dateIn(rest)
  if (found === 'pack') return null
  const number = /\b(?:issue|no|nr|num|number) (\d{1,5})\b/.exec(rest)
  if (!found && !number) return null
  const before = rest.slice(0, found ? found.at : number!.index).trim().split(' ').filter(Boolean)
  const extra = before.filter((w) => !FILLER.has(w) && !/^\d+$/.test(w))
  if (extra.length) return extra.length > 4 ? null : { other: `${publication} ${before.filter((w) => !/^\d+$/.test(w) && !(FILLER.has(w) && w !== 'the' && w !== 'of' && w !== 'and')).map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ')}` }
  const plain = found ? before.find((w) => /^\d{1,5}$/.test(w)) : undefined
  return { date: found?.date ?? null, byDay: found?.byDay ?? false, label: number?.[1] ?? plain ?? null }
}

/** Days apart at which two dates still name one issue of a weekly: the day it is dated and the day it is out. */
const SAME_WEEK = 3
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000

export interface WantedIssue {
  publication: string
  date: string
  label: string | null
  /** Out more than once a month, so the month alone doesn't say which issue. */
  weekly?: boolean
}

/** Whether a release name read as an issue is this one. */
export function isIssue(name: IssueName, issue: Pick<WantedIssue, 'date' | 'label' | 'weekly'>): boolean {
  if (!name.date) return !!name.label && name.label === issue.label
  if (issue.weekly) return name.byDay && daysApart(name.date, issue.date) <= SAME_WEEK
  return name.date.slice(0, 7) === issue.date.slice(0, 7)
}

/** Whether a release is the wanted issue, by its name alone. */
export function fitsIssue(release: string, issue: WantedIssue): boolean {
  const name = readIssue(release, issue.publication)
  return !!name && !('other' in name) && isIssue(name, issue)
}
