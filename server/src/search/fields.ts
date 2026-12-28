/** Words that look in one place only: author:, title:, series:, tag: and year:. */
export const SEARCH_FIELDS = ['author', 'title', 'series', 'tag', 'year'] as const
export type SearchField = (typeof SEARCH_FIELDS)[number]

export interface ParsedQuery {
  /** What is left once the field words are taken out. */
  rest: string
  fields: { field: Exclude<SearchField, 'year'>; value: string }[]
  years: { from: number; to: number }[]
}

// The value is one word, or several in quotes.
const FIELD = /(^|\s)(author|title|series|tag|year):(?:"([^"]*)"?|(\S+))/gi

/** Splits a search into its field words and the rest. A year is one (1969) or a span (1960-1969). */
export function parseQuery(q: string): ParsedQuery {
  const parsed: ParsedQuery = { rest: '', fields: [], years: [] }
  parsed.rest = q
    .replace(FIELD, (all: string, space: string, name: string, quoted: string | undefined, word: string | undefined) => {
      const field = name.toLowerCase() as SearchField
      const value = (quoted ?? word ?? '').replace(/[%_\\]/g, '').trim().toLowerCase()
      if (!value) return space
      if (field !== 'year') parsed.fields.push({ field, value })
      else {
        const span = /^(\d{4})(?:-|\.\.)?(\d{4})?$/.exec(value)
        // What isn't a year stays an ordinary word.
        if (!span) return all
        const from = Number(span[1])
        parsed.years.push({ from, to: Number(span[2] ?? span[1]) })
      }
      return space
    })
    .replace(/\s+/g, ' ')
    .trim()
  return parsed
}

export const hasFields = (p: ParsedQuery) => p.fields.length > 0 || p.years.length > 0

/** How many letters have to change, add, drop or swap to turn one word into the other, giving up past `most`. */
export function distance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1
  let before: number[] = []
  let last = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, before[j - 2] + 1)
      row.push(best)
    }
    if (Math.min(...row) > most) return most + 1
    before = last
    last = row
  }
  return last[b.length]
}
