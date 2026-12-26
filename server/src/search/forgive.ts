import { Op } from 'sequelize'
import { visibleWorks, type Access } from '../auth/access.js'
import { Contributor, Series, Work, WorkContributor, WorkSeries, WorkTag } from '../model/index.js'
import { distance, parseQuery } from './fields.js'
import { normalise } from './text.js'

/** Books whose words are looked through for a likely spelling. */
const BOOKS = 50_000
/** A search of more words than this is not one with a slip in it. */
const WORDS = 8

const WORD = /[\p{L}\p{N}]+/gu

type Words = Map<string, { plain: string; times: number }>

/** The last few word lists read, so typing a search that finds nothing doesn't read them for every letter. */
const kept = new Map<string, { at: number; words: Promise<Words> }>()
const KEEP_MS = 60_000

async function vocabulary(access: Access): Promise<Words> {
  // People with the same limits see the same books. A book added or removed makes the list out of date.
  const key = JSON.stringify([Work.sequelize!.getDatabaseName(), await Work.count(), { ...access, userId: '' }])
  for (const [old, { at }] of kept) if (Date.now() - at > KEEP_MS) kept.delete(old)
  const have = kept.get(key)
  if (have) return have.words
  const words = readWords(access)
  words.catch(() => kept.delete(key))
  if (kept.size >= 4) kept.delete(kept.keys().next().value!)
  kept.set(key, { at: Date.now(), words })
  return words
}

/** The words in the titles, names and tags of the books a person can see, each with how often it comes. */
async function readWords(access: Access): Promise<Words> {
  const words: Words = new Map()
  const add = (text: unknown) => {
    for (const word of String(text ?? '').toLowerCase().match(WORD) ?? []) {
      const have = words.get(word)
      if (have) have.times++
      else words.set(word, { plain: normalise(word), times: 1 })
    }
  }
  const works = (await Work.findAll({
    attributes: ['id', 'title', 'subtitle'],
    where: { [Op.and]: [{ [Op.or]: [{ status: null }, { status: { [Op.notIn]: ['wanted', 'upcoming'] } }] }, visibleWorks(access)] },
    limit: BOOKS,
    raw: true
  })) as unknown as { id: string; title: string; subtitle: string | null }[]
  for (const w of works) {
    add(w.title)
    add(w.subtitle)
  }
  const ids = works.map((w) => w.id)
  // In pieces, as some databases limit how many values one query takes.
  for (let at = 0; at < ids.length; at += 500) {
    const workId = { [Op.in]: ids.slice(at, at + 500) }
    const [people, series, tags] = await Promise.all([
      WorkContributor.findAll({ attributes: ['id'], where: { workId }, include: [{ model: Contributor, as: 'contributor', attributes: ['name'] }] }),
      WorkSeries.findAll({ attributes: ['id'], where: { workId }, include: [{ model: Series, as: 'series', attributes: ['name'] }] }),
      WorkTag.findAll({ attributes: ['tag'], where: { workId }, raw: true })
    ])
    for (const p of people) add((p.get('contributor') as Contributor | null)?.get('name'))
    for (const s of series) add((s.get('series') as Series | null)?.get('name'))
    for (const t of tags as unknown as { tag: string }[]) add(t.tag)
  }
  return words
}

/**
 * The same search with small slips put right, or null when there is nothing to put right. A word
 * found somewhere as written is left alone; a short one is too easily some other word to guess at.
 */
export async function correctQuery(q: string, access: Access): Promise<string | null> {
  const parsed = parseQuery(q)
  const typed = [parsed.rest, ...parsed.fields.map((f) => f.value)].join(' ').toLowerCase().match(WORD) ?? []
  const wrong = [...new Set(typed)].filter((w) => w.length >= 4 && !/^\d+$/.test(w)).slice(0, WORDS)
  if (!wrong.length) return null
  const known = await vocabulary(access)
  const fixes = new Map<string, string>()
  for (const word of wrong) {
    const plain = normalise(word)
    const most = plain.length >= 7 ? 2 : 1
    let best: { word: string; away: number; times: number } | null = null
    for (const [candidate, { plain: other, times }] of known) {
      if (other.includes(plain)) {
        // Written right (or the start of a word): only a different accent is worth changing.
        best = candidate.includes(word) ? null : { word: candidate, away: 0, times }
        if (!best) break
        continue
      }
      const away = distance(plain, other, most)
      if (away <= most && (!best || away < best.away || (away === best.away && times > best.times))) best = { word: candidate, away, times }
    }
    if (best) fixes.set(word, best.word)
  }
  if (!fixes.size) return null
  // Field names are left as they are.
  return q.replace(/[\p{L}\p{N}]+(?![\p{L}\p{N}:])/gu, (word) => fixes.get(word.toLowerCase()) ?? word)
}
