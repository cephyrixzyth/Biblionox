import type { SyncMap } from '@biblionox/sdk'
import { Op } from 'sequelize'
import { BookText, BookTextFile, Edition, File, Holding, ReadAlong } from '../model/index.js'
import { audioFilesOf, inputKeyFor, loadMap } from '../readalong/store.js'
import { normalise } from '../search/text.js'
import { matchHref, type Place } from './guide.js'

/**
 * Where a listener is in the text of a book, so an audiobook can have the same recap as its
 * ebook without telling anything the listener has not heard yet.
 *
 * An audiobook has no text of its own. With a read-along (the ebook's sentences timed against
 * the audio) the place is exact: the last sentence that was heard in the audio and ends before
 * the listener's position, found again in the ebook's stored text. Without one, the only thing
 * known is how far through the recording the listener is, which is not the same as how far
 * through the ebook (forewords, appendices, credits), so that is an estimate the listener has to
 * ask for, and a wide margin is held back.
 */
export interface AudioPlace {
  /** The read text the recap is written from, or null when this book has none this person may open. */
  text: BookTextFile | null
  /** readalong: exact. estimate: by how far through the recording. null: an estimate is possible but was not asked for. */
  how: 'readalong' | 'estimate' | null
  place: Place
}

/** Held back from an estimated place, on top of what a bare fraction already holds back. */
const ESTIMATE_MARGIN = 0.07

const seconds = (f: File) => Number(f.get('durationSec')) || 0

/** How far a sentence may sit from where the last one ended and still be taken as the next one. */
const WINDOW = 4000

/**
 * The first stored passage the listener has not heard to its end. Sentences are in reading order;
 * the ones counted as heard stop at the last sentence that was matched in the audio (not one whose
 * time was guessed between its neighbours) and ends at or before the position.
 */
export async function heardSeq(map: SyncMap, trackStarts: number[], position: number, textFileId: string): Promise<number | null> {
  let last = -1
  for (const [i, s] of map.sentences.entries()) {
    if (s.kind === 'unread') continue
    const start = trackStarts[s.track]
    if (start === undefined) return null
    // The first sentence still being read, or not started: nothing from here on has been heard.
    if (start + s.end > position) break
    if (s.kind === 'matched') last = i
  }
  const rows = await BookText.findAll({ where: { textFileId, href: { [Op.ne]: null } }, attributes: ['seq', 'href'], order: [['seq', 'ASC']] })
  if (!rows.length) return null
  if (last < 0) return rows[0].get('seq') as number
  const open = map.sentences[last].href
  const href = matchHref([...new Set(rows.map((r) => r.get('href') as string))], open)
  if (!href) return null
  const section = await BookText.findAll({ where: { textFileId, href }, attributes: ['seq', 'norm'], order: [['seq', 'ASC']] })
  // Walk the heard sentences of this section through its stored text. A sentence that can't be
  // found is skipped, which only ever leaves the place further back.
  const ends: number[] = []
  let text = ''
  for (const p of section) {
    text += (text ? ' ' : '') + (p.get('norm') as string)
    ends.push(text.length)
  }
  let at = 0
  for (let i = 0; i <= last; i++) {
    const s = map.sentences[i]
    if (s.href !== open) continue
    const want = normalise(s.text)
    if (!want) continue
    const found = text.indexOf(want, at)
    if (found >= 0 && found - at <= WINDOW) at = found + want.length
  }
  let readSeq = section[0].get('seq') as number
  for (const [i, p] of section.entries()) {
    if (ends[i] > at) break
    readSeq = (p.get('seq') as number) + 1
  }
  return readSeq
}

/** The read text of a work's ebooks, the longest first. */
async function textsOfWork(workId: string): Promise<BookTextFile[]> {
  const rows = await BookTextFile.findAll({ where: { workId, status: 'done', passages: { [Op.gt]: 0 } } })
  return rows.sort((a, b) => (b.get('passages') as number) - (a.get('passages') as number))
}

/**
 * The listener's place in the book's text. `mayOpen` says whether this person may open a file,
 * so a recap is never written from an ebook they have no access to.
 */
export async function audioPlace(holdingId: string, position: number, options: { estimate?: boolean; mayOpen: (fileId: string) => Promise<boolean> }): Promise<AudioPlace> {
  const none: AudioPlace = { text: null, how: null, place: {} }
  const holding = await Holding.findByPk(holdingId, { attributes: ['id'], include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] })
  const workId = (holding?.get('edition') as Edition | undefined)?.get('workId') as string | undefined
  if (!workId) return none
  const audio = await audioFilesOf(holdingId)
  if (!audio.length) return none
  const pos = Number.isFinite(position) ? Math.max(0, position) : 0

  const rows = await ReadAlong.findAll({ where: { audioHoldingId: holdingId, status: 'ready', data: { [Op.ne]: null } }, order: [['updatedAt', 'DESC']] })
  for (const row of rows) {
    const fileId = row.get('textFileId') as string
    const ids = row.get('audioFileIds') as string[]
    // Only a read-along made from these very files, in this order, says where the listener is.
    if (ids.length !== audio.length || ids.some((id, i) => id !== audio[i].get('id'))) continue
    const textFile = await File.findByPk(fileId)
    if (!textFile || inputKeyFor(textFile, audio) !== row.get('inputKey') || !(await options.mayOpen(fileId))) continue
    const text = await BookTextFile.findOne({ where: { fileId, status: 'done', passages: { [Op.gt]: 0 } } })
    const map = text && loadMap(row)
    if (!text || !map) continue
    const starts: number[] = []
    let t = 0
    for (const f of audio) {
      starts.push(t)
      t += seconds(f)
    }
    const readSeq = await heardSeq(map, starts, pos, text.get('id') as string)
    if (readSeq !== null) return { text, how: 'readalong', place: { readSeq } }
  }

  let text: BookTextFile | null = null
  for (const candidate of await textsOfWork(workId)) {
    if (await options.mayOpen(candidate.get('fileId') as string)) {
      text = candidate
      break
    }
  }
  const total = audio.reduce((n, f) => n + seconds(f), 0)
  if (!text || total <= 0) return none
  if (!options.estimate) return { text, how: null, place: {} }
  const heard = Math.min(1, pos / total)
  return { text, how: 'estimate', place: { fraction: heard >= 0.995 ? 1 : Math.max(0, heard - ESTIMATE_MARGIN) } }
}
