import { Op } from 'sequelize'
import { BookImpression, isRating, WorkUserState } from '../model/index.js'
import { JournalInputError } from './service.js'

/** The parts of a book that can have stars of their own. */
export const ASPECTS = ['plot', 'characters', 'writing', 'setting', 'ending', 'narration'] as const
export const MOODS = ['adventurous', 'challenging', 'cosy', 'dark', 'emotional', 'funny', 'hopeful', 'informative', 'inspiring', 'lighthearted', 'mysterious', 'reflective', 'relaxing', 'romantic', 'sad', 'scary', 'tense'] as const
export const PACES = ['slow', 'medium', 'fast'] as const
const MAX_NOTES = 20
const NOTE_LENGTH = 60

type Aspects = Partial<Record<(typeof ASPECTS)[number], number>>
export interface Impression {
  aspects: Aspects
  moods: string[]
  pace: string | null
  contentNotes: string[]
}

const bad = (m: string) => new JournalInputError(m)
const fold = (s: string) => s.toLocaleLowerCase()

/** Checks a change from a request. A part that isn't sent is left as it is. */
function cleanChange(input: unknown): { aspects?: Record<string, number | null>; moods?: string[]; pace?: string | null; contentNotes?: string[] } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const out: ReturnType<typeof cleanChange> = {}
  if (raw.aspects !== undefined) {
    if (!raw.aspects || typeof raw.aspects !== 'object') throw bad('aspects must be an object')
    const entries = Object.entries(raw.aspects)
    for (const [key, stars] of entries) {
      if (!(ASPECTS as readonly string[]).includes(key)) throw bad(`aspects can be ${ASPECTS.join(', ')}`)
      if (stars !== null && !isRating(stars)) throw bad('rating must be 0.25 to 5 in quarter stars, or null')
    }
    out.aspects = Object.fromEntries(entries)
  }
  if (raw.moods !== undefined) {
    if (!Array.isArray(raw.moods) || !raw.moods.every((m) => (MOODS as readonly unknown[]).includes(m))) throw bad(`moods can be ${MOODS.join(', ')}`)
    out.moods = [...new Set(raw.moods as string[])]
  }
  if (raw.pace !== undefined) {
    if (raw.pace !== null && !(PACES as readonly unknown[]).includes(raw.pace)) throw bad(`pace must be ${PACES.join(', ')}, or null`)
    out.pace = raw.pace as string | null
  }
  if (raw.contentNotes !== undefined) {
    if (!Array.isArray(raw.contentNotes) || !raw.contentNotes.every((n) => typeof n === 'string')) throw bad('contentNotes must be a list of texts')
    const seen = new Map<string, string>()
    for (const n of raw.contentNotes as string[]) {
      const text = n.replace(/\s+/g, ' ').trim().slice(0, NOTE_LENGTH)
      if (text && !seen.has(fold(text))) seen.set(fold(text), text)
    }
    out.contentNotes = [...seen.values()].slice(0, MAX_NOTES)
  }
  return out
}

const impressionJson = (row: BookImpression | null): Impression => ({
  aspects: (row?.get('aspects') as Aspects) ?? {},
  moods: (row?.get('moods') as string[]) ?? [],
  pace: (row?.get('pace') as string | null) ?? null,
  contentNotes: (row?.get('contentNotes') as string[]) ?? []
})

export async function saveImpression(userId: string, workId: string, input: unknown): Promise<Impression> {
  const change = cleanChange(input)
  const [row] = await BookImpression.findOrCreate({ where: { userId, workId }, defaults: { userId, workId } })
  const aspects = Object.fromEntries(Object.entries({ ...impressionJson(row).aspects, ...change.aspects }).filter(([, stars]) => stars !== null))
  await row.update({ ...change, aspects })
  return impressionJson(row)
}

/** Most mentioned first. */
function tally(lists: string[][]) {
  const found = new Map<string, { label: string; count: number }>()
  for (const label of lists.flat()) {
    const entry = found.get(fold(label)) ?? { label, count: 0 }
    entry.count++
    found.set(fold(label), entry)
  }
  return [...found.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

/** What this person said about a book, and what everyone else here did, without books they keep private. */
export async function impressionsOf(userId: string, workId: string) {
  const [rows, hidden] = await Promise.all([
    BookImpression.findAll({ where: { workId } }),
    WorkUserState.findAll({ attributes: ['userId'], where: { workId, private: true, userId: { [Op.ne]: userId } } })
  ])
  const secret = new Set(hidden.map((h) => h.get('userId') as string))
  const others = rows
    .filter((r) => r.get('userId') !== userId && !secret.has(r.get('userId') as string))
    .map(impressionJson)
    .filter((i) => i.moods.length || i.pace || i.contentNotes.length || Object.keys(i.aspects).length)
  const aspects: Aspects = {}
  for (const key of ASPECTS) {
    const stars = others.map((o) => o.aspects[key]).filter((s): s is number => typeof s === 'number')
    if (stars.length) aspects[key] = Math.round((stars.reduce((a, b) => a + b, 0) / stars.length) * 100) / 100
  }
  const ids = (list: string[][]) => tally(list).map(({ label, count }) => ({ id: label, count }))
  return {
    mine: impressionJson(rows.find((r) => r.get('userId') === userId) ?? null),
    others: {
      people: others.length,
      aspects,
      moods: ids(others.map((o) => o.moods)),
      pace: ids(others.map((o) => (o.pace ? [o.pace] : []))),
      contentNotes: tally(others.map((o) => o.contentNotes)).map(({ label, count }) => ({ text: label, count }))
    }
  }
}
