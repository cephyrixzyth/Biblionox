import type { GuideEntryInfo } from '@biblionox/api-client'

export interface Tie {
  a: string
  b: string
  /** The notes that name them together. */
  notes: string[]
}

/** The most names drawn at once; more than this can't be told apart in a side panel. */
export const MOST_DRAWN = 14

const fold = (s: string) => s.toLocaleLowerCase()
const words = (s: string): string[] => fold(s).match(/[\p{L}\p{N}]+/gu) ?? []

/** Every way a note may name each entry: its names, and the first and last word of a longer name when nobody else has them. */
function namesOf(entries: GuideEntryInfo[]): Map<string, string[][]> {
  const single = new Map<string, Set<string>>()
  for (const e of entries)
    for (const name of [e.name, ...e.aliases]) {
      const w = words(name)
      for (const x of new Set([w[0], w.at(-1)])) if (x && x.length > 2) single.set(x, (single.get(x) ?? new Set()).add(e.name))
    }
  return new Map(
    entries.map((e) => {
      const whole = [e.name, ...e.aliases].map(words).filter((w) => w.length)
      // "Mrs Vale" and "the harbour" are not told by their first words.
      const part = e.kind === 'character' ? whole.filter((w) => w.length > 1).flatMap((w) => [w[0]!, w.at(-1)!]).filter((x) => single.get(x)?.size === 1 && !TITLES.has(x)).map((x) => [x]) : []
      return [e.name, [...whole, ...part]]
    })
  )
}
const TITLES = new Set(['the', 'mrs', 'miss', 'mister', 'doctor', 'captain', 'sir', 'lady', 'lord', 'aunt', 'uncle', 'king', 'queen', 'señor', 'señora', 'don', 'doña', 'los', 'las'])

/** Who is named together in the notes of the guide, the strongest ties first. */
export function tiesIn(entries: GuideEntryInfo[]): Tie[] {
  const people = entries.filter((e) => e.kind === 'character' || e.kind === 'group')
  const names = namesOf(people)
  const ties = new Map<string, Tie>()
  for (const e of people)
    for (const { note } of e.notes) {
      const said = ` ${words(note).join(' ')} `
      for (const other of people) {
        if (other === e || !names.get(other.name)!.some((n) => said.includes(` ${n.join(' ')} `))) continue
        const [a, b] = [e.name, other.name].sort((x, y) => x.localeCompare(y))
        const key = `${a}\n${b}`
        const tie = ties.get(key) ?? { a, b, notes: [] }
        if (!tie.notes.includes(note)) tie.notes.push(note)
        ties.set(key, tie)
      }
    }
  return [...ties.values()].sort((x, y) => y.notes.length - x.notes.length || x.a.localeCompare(y.a) || x.b.localeCompare(y.b))
}

/** The names to draw, in an order round the ring that keeps those tied together near each other. */
export function ring(ties: Tie[]): string[] {
  const weight = new Map<string, number>()
  for (const t of ties) for (const n of [t.a, t.b]) weight.set(n, (weight.get(n) ?? 0) + t.notes.length)
  const left = new Set([...weight].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, MOST_DRAWN).map(([n]) => n))
  const out: string[] = []
  const pull = (n: string, to: string[]) => ties.reduce((sum, t) => sum + ((t.a === n && to.includes(t.b)) || (t.b === n && to.includes(t.a)) ? t.notes.length : 0), 0)
  while (left.size) {
    const near = out.slice(-2)
    const next = [...left].sort((x, y) => pull(y, near) - pull(x, near) || pull(y, out) - pull(x, out) || weight.get(y)! - weight.get(x)!)[0]
    out.push(next)
    left.delete(next)
  }
  return out
}
