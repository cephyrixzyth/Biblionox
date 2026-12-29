import { type Transaction } from 'sequelize'
import { visibleWorkSql, type Access } from '../auth/access.js'
import { MetadataValue, Work } from '../model/index.js'
import { providerOrder } from './providers.js'

/** A Dewey number as libraries write it ("823/.912 22" is 823.912), or nothing when it isn't one. */
export function cleanDdc(value: unknown): string | undefined {
  // Slashes and primes mark where a small library may cut the number short.
  const s = String(value ?? '').replace(/['\u2032]|\/(?=\.?\d)/g, '').trim()
  const m = /^(\d{3})(?:\.(\d+))?(?![\d])/.exec(s)
  return m ? (m[1] + (m[2] ? `.${m[2]}` : '')).slice(0, 24) : undefined
}

interface CallNumber {
  letters: string
  number: string
  decimals: string
  /** The rest, in capitals: cutters, a year, a volume. */
  rest: string[]
}

function parseLcc(value: unknown): CallNumber | undefined {
  // Open Library pads the parts so that they sort: "PR-6045.00000000.O72 T6 2005".
  const s = String(value ?? '').toUpperCase().trim().replace(/^([A-Z]{1,3})-+/, '$1')
  const m = /^([A-HJ-NP-VZ][A-Z]{0,2})\s*(\d{1,4})(?:\.(\d+))?(?!\d)(.*)$/.exec(s)
  if (!m || Number(m[2]) === 0) return undefined
  return { letters: m[1], number: String(Number(m[2])), decimals: (m[3] ?? '').replace(/0+$/, ''), rest: m[4].split(/[^A-Z0-9]+/).filter(Boolean) }
}

/** A Library of Congress call number, spaced as on a spine: "PR6045 .O72 T6 2005". */
export function cleanLcc(value: unknown): string | undefined {
  const c = parseLcc(value)
  if (!c) return undefined
  const rest = c.rest.map((part, i) => (i === 0 && /^[A-Z]\d/.test(part) ? `.${part}` : part))
  return [c.letters + c.number + (c.decimals ? `.${c.decimals}` : ''), ...rest].join(' ').slice(0, 60).trim()
}

/** The same as letters and digits alone, padded so that text order is shelf order in every database. */
export function lccKey(value: unknown): string | undefined {
  const c = parseLcc(value)
  if (!c) return undefined
  return (c.letters.padEnd(3, '0') + c.number.padStart(4, '0') + c.decimals.padEnd(4, '0') + c.rest.join('')).slice(0, 80)
}

/** What a Dewey number starts with, for a filter: 8, 82, 823 or 823.9. */
export function ddcPrefix(value: string): string | undefined {
  const s = value.trim()
  return /^\d{1,3}$|^\d{3}\.\d{1,20}$/.test(s) ? s : undefined
}

/** What the sort form starts with for a class: Q is all of Q, QA only QA, QA76 only that number. */
export function lccPrefix(value: string): string | undefined {
  const m = /^([A-HJ-NP-VZ][A-Z]{0,2})(?:(\d{1,4})(?:\.(\d+))?)?$/.exec(value.toUpperCase().replace(/\s+/g, ''))
  if (!m) return undefined
  if (!m[2]) return m[1].length === 1 ? m[1] : m[1].padEnd(3, '0')
  return m[1].padEnd(3, '0') + m[2].padStart(4, '0') + (m[3] ?? '')
}

/**
 * Brings a book's class columns, which the filters and the shelf order go by, up to date with the
 * numbers it shows: the person's own, else the first source's in priority order, else the file's.
 */
export async function syncClasses(workId: string, transaction?: Transaction) {
  const rows = await MetadataValue.findAll({ where: { entityType: 'work', entityId: workId, field: ['ddc', 'lcc'] }, transaction })
  const shown = (field: string) => {
    const bySource = new Map(rows.filter((r) => r.get('field') === field).map((r) => [r.get('source') as string, r.get('value')]))
    const order = ['user', ...providerOrder().map((p) => `provider:${p}`), ...[...bySource.keys()].filter((s) => s.startsWith('provider:')), 'file']
    const source = order.find((s) => bySource.has(s))
    return source ? bySource.get(source) : undefined
  }
  const lcc = shown('lcc')
  // Silent: covers are asked for by the time of the last change, and this changes no cover.
  await Work.update({ ddc: cleanDdc(shown('ddc')) ?? null, lcc: cleanLcc(lcc) ?? null, lccSort: lccKey(lcc) ?? null }, { where: { id: workId }, silent: true, transaction })
}

export type Scheme = 'ddc' | 'lcc'
export interface ClassCount {
  code: string
  books: number
}

/** The next level down below a class, with how many books a person can see in each. */
export async function classLevel(scheme: Scheme, at: string, access: Access): Promise<{ classes: ClassCount[]; books: number }> {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  const column = scheme === 'ddc' ? 'ddc' : 'lccSort'
  const visible = visibleWorkSql(access, `w.${c('id')}`, `w.${c('ageRating')}`)
  const prefix = at ? (scheme === 'ddc' ? ddcPrefix(at) : lccPrefix(at)) : ''
  if (prefix === undefined) return { classes: [], books: 0 }
  const [rows] = (await sequelize.query(
    `SELECT w.${c(column)} AS ${c('code')}, COUNT(*) AS ${c('books')} FROM ${c('works')} w WHERE (w.${c('status')} IS NULL OR w.${c('status')} NOT IN ('wanted', 'upcoming')) ` +
      `AND w.${c(column)} LIKE ${sequelize.escape(`${prefix}%`)}${visible ? ` AND ${visible}` : ''} GROUP BY w.${c(column)}`
  )) as unknown as [{ code: string; books: number | string }[]]
  const counts = new Map<string, number>()
  let books = 0
  for (const row of rows) {
    const n = Number(row.books)
    books += n
    const code = scheme === 'ddc' ? row.code.slice(0, Math.min(3, at.length + 1)) : at ? row.code.slice(0, 3).replace(/0+$/, '') : row.code[0]
    if (code !== at || (scheme === 'lcc' && at.length === 1)) counts.set(code, (counts.get(code) ?? 0) + n)
  }
  return { classes: [...counts].map(([code, n]) => ({ code, books: n })).sort((a, b) => (a.code < b.code ? -1 : 1)), books }
}
