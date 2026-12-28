import { BookDetails, Work } from '../model/index.js'
import { JournalInputError } from './service.js'

/** What one person notes about a book for themselves. Nobody else sees it. */
export interface OwnDetails {
  /** Who gave, lent or recommended it. */
  source: string | null
  /** A status in their own words, beside the built-in ones. */
  status: string | null
  /** How much heat or spice there is, 0 to 5. */
  heat: number | null
  tropes: string[]
  /** Fields the person made up, by name. */
  fields: Record<string, string>
  /** Answers to the questions asked after a book, by question. */
  thoughts: Record<string, string>
}

const bad = (m: string) => new JournalInputError(m)
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()
const fold = (s: string) => s.toLocaleLowerCase()

function line(v: unknown, key: string, max: number): string | null {
  if (v === null) return null
  if (typeof v !== 'string') throw bad(`${key} must be a text`)
  return tidy(v).slice(0, max) || null
}

function texts(v: unknown, key: string, most: number, longest: number): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${key} must be an object`)
  const out: Record<string, string> = {}
  for (const [name, text] of Object.entries(v)) {
    if (typeof text !== 'string') throw bad(`${key} must hold texts`)
    if (tidy(name) && text.trim()) out[tidy(name).slice(0, 60)] = text.trim().slice(0, longest)
  }
  if (Object.keys(out).length > most) throw bad(`${key} can hold ${most} at most`)
  return out
}

function clean(input: unknown): Partial<OwnDetails> {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const out: Partial<OwnDetails> = {}
  if (raw.source !== undefined) out.source = line(raw.source, 'source', 120)
  if (raw.status !== undefined) out.status = line(raw.status, 'status', 60)
  if (raw.heat !== undefined) {
    if (raw.heat !== null && !(Number.isInteger(raw.heat) && (raw.heat as number) >= 0 && (raw.heat as number) <= 5)) throw bad('heat must be 0 to 5, or null')
    out.heat = raw.heat as number | null
  }
  if (raw.tropes !== undefined) {
    if (!Array.isArray(raw.tropes) || raw.tropes.some((t) => typeof t !== 'string')) throw bad('tropes must be a list of texts')
    const seen = new Map<string, string>()
    for (const t of (raw.tropes as string[]).map((x) => tidy(x).slice(0, 60))) if (t && !seen.has(fold(t))) seen.set(fold(t), t)
    out.tropes = [...seen.values()].slice(0, 30)
  }
  if (raw.fields !== undefined) out.fields = texts(raw.fields, 'fields', 30, 500)
  if (raw.thoughts !== undefined) out.thoughts = texts(raw.thoughts, 'thoughts', 20, 4000)
  return out
}

const json = (row: BookDetails | null): OwnDetails => ({
  source: (row?.get('source') as string | null) ?? null,
  status: (row?.get('status') as string | null) ?? null,
  heat: (row?.get('heat') as number | null) ?? null,
  tropes: (row?.get('tropes') as string[] | null) ?? [],
  fields: (row?.get('fields') as Record<string, string> | null) ?? {},
  thoughts: (row?.get('thoughts') as Record<string, string> | null) ?? {}
})

export const detailsOf = async (userId: string, workId: string) => json(await BookDetails.findOne({ where: { userId, workId } }))

export async function saveDetails(userId: string, workId: string, input: unknown): Promise<OwnDetails> {
  const change = clean(input)
  const [row] = await BookDetails.findOrCreate({ where: { userId, workId }, defaults: { userId, workId } })
  await row.update(change)
  return json(row)
}

type Named = { id: string; title: string }
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** Every value a person has used, with the books under it. Spelling that differs only in capitals is one value. */
export async function detailLists(userId: string, maySee: (workIds: string[]) => Promise<Set<string>>) {
  const rows = await BookDetails.findAll({ where: { userId } })
  const seen = await maySee(rows.map((r) => r.get('workId') as string))
  const works: { work: Named; own: OwnDetails }[] = []
  for (let i = 0; i < rows.length; i += 500) {
    const some = rows.slice(i, i + 500).filter((r) => seen.has(r.get('workId') as string))
    const titles = new Map((await Work.findAll({ attributes: ['id', 'title'], where: { id: some.map((r) => r.get('workId') as string) } })).map((w) => [w.get('id') as string, w.get('title') as string]))
    for (const r of some) {
      const id = r.get('workId') as string
      if (titles.has(id)) works.push({ work: { id, title: titles.get(id)! }, own: json(r) })
    }
  }
  works.sort((a, b) => byName(a.work.title, b.work.title))

  const group = (valuesOf: (own: OwnDetails) => (string | null | undefined)[]) => {
    const groups = new Map<string, { value: string; works: Named[] }>()
    for (const { work, own } of works)
      for (const value of valuesOf(own)) {
        if (!value) continue
        const g = groups.get(fold(value)) ?? { value, works: [] }
        g.works.push(work)
        groups.set(fold(value), g)
      }
    return [...groups.values()].sort((a, b) => byName(a.value, b.value))
  }
  const names = [...new Set(works.flatMap((w) => Object.keys(w.own.fields)))].sort(byName)
  return {
    statuses: group((o) => [o.status]),
    sources: group((o) => [o.source]),
    tropes: group((o) => o.tropes),
    fields: names.map((name) => ({ name, values: group((o) => [o.fields[name]]) }))
  }
}
