import type { WorkRules } from '@biblionox/api-client'

const LISTS = ['genres', 'tags', 'publishers', 'languages'] as const
const WORDS = ['q', 'format', 'status', 'authorId', 'seriesId', 'ddc', 'lcc'] as const
const NUMBERS = ['addedWithinDays', 'minRating', 'yearFrom', 'yearTo'] as const

/** The filters as the part of the page address after "?", so a filtered view can be kept or shared. */
export function rulesToQuery(rules: WorkRules): string {
  const out = new URLSearchParams()
  for (const k of WORDS) if (rules[k]) out.set(k, rules[k])
  for (const k of LISTS) for (const v of rules[k] ?? []) out.append(k, v)
  for (const k of NUMBERS) if (rules[k]) out.set(k, String(rules[k]))
  if (rules.favourite) out.set('favourite', '1')
  if (rules.sort && rules.sort !== 'title') out.set('sort', rules.sort)
  return out.toString()
}

/** The other way. What isn't understood is left out, as an address can be typed by hand. */
export function rulesFromQuery(query: string | undefined): WorkRules {
  const given = new URLSearchParams(query ?? '')
  const rules: WorkRules = {}
  for (const k of WORDS) {
    const v = given.get(k)
    if (v) (rules as Record<string, unknown>)[k] = v
  }
  for (const k of LISTS) {
    const v = given.getAll(k).filter(Boolean)
    if (v.length) rules[k] = v
  }
  for (const k of NUMBERS) {
    const n = Number(given.get(k))
    if (n > 0) rules[k] = n
  }
  if (given.get('favourite') === '1') rules.favourite = true
  const sort = given.get('sort')
  if (sort && ['author', 'added', 'rating', 'ddc', 'lcc'].includes(sort)) rules.sort = sort as WorkRules['sort']
  return rules
}
