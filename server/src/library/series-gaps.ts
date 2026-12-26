/** Series numbered higher than this are numbered by date or catalogue number, not one after another. */
const HIGHEST = 500
/** At most this many missing numbers are listed for one series. */
const MOST = 50

/**
 * The whole numbers missing between 1 and the highest one there is. A half number (2.5) stands
 * beside its whole one and fills no hole, and a series numbered in the hundreds of thousands, by
 * year or by date has no holes to speak of.
 */
export function seriesGaps(positions: (string | number | null | undefined)[]): number[] {
  const have = new Set<number>()
  let max = 0
  for (const position of positions) {
    const n = typeof position === 'number' ? position : Number.parseFloat(position ?? '')
    if (!Number.isFinite(n) || n < 0) continue
    if (n > HIGHEST) return []
    have.add(Math.floor(n))
    max = Math.max(max, Math.floor(n))
  }
  const gaps: number[] = []
  for (let i = 1; i <= max && gaps.length < MOST; i++) if (!have.has(i)) gaps.push(i)
  return gaps
}
