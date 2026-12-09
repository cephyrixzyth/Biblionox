import type { ChapterStatus, GroupPrefs } from '../model/index.js'

const DAY = 86_400_000

export interface ChapterRow {
  id: string
  key: string
  number: number | null
  scanlator: string | null
  status: ChapterStatus
  foundAt: Date
}

export interface Choice {
  status: ChapterStatus
  reason: string | null
}

/** Statuses the group rules may change. Anything else was settled by a download or a person. */
const OPEN: ChapterStatus[] = ['wanted', 'waiting', 'skipped']
/** A release of the chapter already taken: the others are not needed. */
const TAKEN: ChapterStatus[] = ['queued', 'downloading', 'downloaded']

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()

/** Merges the server-wide preferences with the series' own: the series' lists come first. */
export function mergePrefs(series: GroupPrefs | null | undefined, global: GroupPrefs | null | undefined): Required<GroupPrefs> {
  const uniq = (xs: string[]) => {
    const seen = new Map<string, string>()
    for (const x of xs) if (x.trim() && !seen.has(norm(x))) seen.set(norm(x), x.trim())
    return [...seen.values()]
  }
  return {
    prefer: uniq([...(series?.prefer ?? []), ...(global?.prefer ?? [])]),
    block: uniq([...(series?.block ?? []), ...(global?.block ?? [])]),
    patienceDays: Math.max(0, Number(series?.patienceDays ?? global?.patienceDays ?? 0) || 0)
  }
}

/**
 * Picks one release per chapter number when several groups released it. Blocked groups are
 * never taken; preferred groups are taken first; with patience set, a chapter only out from
 * other groups waits that many days (from when it was first seen) for a preferred group.
 * Returns the new status for every row whose status should change.
 */
export function chooseReleases(rows: ChapterRow[], prefs: Required<GroupPrefs>, now = new Date()): Map<string, Choice> {
  const out = new Map<string, Choice>()
  const set = (r: ChapterRow, status: ChapterStatus, reason: string | null) => {
    if (r.status !== status || reason !== null) out.set(r.id, { status, reason })
  }
  const prefer = prefs.prefer.map(norm)
  const block = new Set(prefs.block.map(norm))
  const groups = new Map<string, ChapterRow[]>()
  for (const r of rows) {
    const k = r.number === null ? `key:${r.key}` : `n:${r.number}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  for (const list of groups.values()) {
    const taken = list.find((r) => TAKEN.includes(r.status))
    const open = list.filter((r) => OPEN.includes(r.status))
    if (!open.length) continue
    if (taken) {
      for (const r of open) set(r, 'skipped', `Already have this chapter${taken.scanlator ? ` from ${taken.scanlator}` : ''}`)
      continue
    }
    const allowed = open.filter((r) => !block.has(norm(r.scanlator)))
    for (const r of open) if (block.has(norm(r.scanlator))) set(r, 'skipped', `${r.scanlator} is blocked`)
    if (!allowed.length) continue
    const rank = (r: ChapterRow) => {
      const i = prefer.indexOf(norm(r.scanlator))
      return i === -1 ? prefer.length : i
    }
    const sorted = [...allowed].sort((a, b) => rank(a) - rank(b) || a.foundAt.getTime() - b.foundAt.getTime() || a.key.localeCompare(b.key))
    const best = sorted[0]
    const firstSeen = Math.min(...list.map((r) => r.foundAt.getTime()))
    const waitUntil = firstSeen + prefs.patienceDays * DAY
    if (prefer.length && rank(best) === prefer.length && prefs.patienceDays > 0 && now.getTime() < waitUntil) {
      const days = Math.ceil((waitUntil - now.getTime()) / DAY)
      for (const r of sorted) set(r, 'waiting', `Waiting up to ${days} more day${days === 1 ? '' : 's'} for ${prefs.prefer.join(' or ')}`)
      continue
    }
    if (best.status !== 'wanted') out.set(best.id, { status: 'wanted', reason: null })
    else if (out.has(best.id)) out.delete(best.id)
    for (const r of sorted.slice(1)) set(r, 'skipped', `Taking the release${best.scanlator ? ` from ${best.scanlator}` : ''} instead`)
  }
  return out
}
