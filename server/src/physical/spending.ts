interface Copy {
  price?: number | null
  currency?: string | null
  boughtOn?: string | null
}
export interface Spending {
  currency: string | null
  total: number
  copies: number
  /** By the year it was bought, those without a date last. */
  years: { year: number | null; total: number; copies: number }[]
}

const money = (n: number) => Math.round(n * 100) / 100

/** Adds up what copies cost. Currencies are kept apart, as nothing here knows what one is worth in another. */
export function spending(copies: Copy[]): Spending[] {
  const all = new Map<string | null, Map<number | null, { total: number; copies: number }>>()
  for (const c of copies) {
    if (!c.price) continue
    const currency = c.currency?.toUpperCase() || null
    const year = Number(c.boughtOn?.slice(0, 4)) || null
    const years = all.get(currency) ?? new Map<number | null, { total: number; copies: number }>()
    const y = years.get(year) ?? { total: 0, copies: 0 }
    years.set(year, { total: y.total + c.price, copies: y.copies + 1 })
    all.set(currency, years)
  }
  const last = (a: number | null, b: number | null) => (a === null ? 1 : b === null ? -1 : a - b)
  return [...all]
    .map(([currency, byYear]) => {
      const years = [...byYear].sort(([a], [b]) => last(a, b)).map(([year, y]) => ({ year, total: money(y.total), copies: y.copies }))
      return { currency, total: money(years.reduce((n, y) => n + y.total, 0)), copies: years.reduce((n, y) => n + y.copies, 0), years }
    })
    .sort((a, b) => b.total - a.total || (a.currency ?? '').localeCompare(b.currency ?? ''))
}
