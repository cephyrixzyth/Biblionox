import type { AlignResult, SyncMap } from '@biblionox/sdk'
import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { Op } from 'sequelize'
import { Edition, File, Holding, ReadAlong } from '../model/index.js'

export type ReadAlongPayload = AlignResult

/** Gzipped and base64-encoded, so it fits a TEXT column on every database. */
export function encodePayload(p: ReadAlongPayload): string {
  return gzipSync(Buffer.from(JSON.stringify(p))).toString('base64')
}

export function decodePayload(data: string): ReadAlongPayload {
  return JSON.parse(gunzipSync(Buffer.from(data, 'base64')).toString('utf8')) as ReadAlongPayload
}

export function loadPayload(row: ReadAlong): ReadAlongPayload | null {
  const data = row.get('data') as string | null
  return data ? decodePayload(data) : null
}

export function loadMap(row: ReadAlong): SyncMap | null {
  return loadPayload(row)?.map ?? null
}

const AUDIO = /\.(mp3|m4a|m4b|mp4|aac|ogg|oga|opus|flac|wav|wma|webm)$/i
const EPUB = /\.(epub|kepub)$/i

export const isAudioFile = (f: File) => AUDIO.test(f.get('path') as string) || String(f.get('mime') ?? '').startsWith('audio/')
export const isEpubFile = (f: File) => EPUB.test(f.get('path') as string) || f.get('mime') === 'application/epub+zip'

/** Audio files of a holding in listening order. */
export async function audioFilesOf(holdingId: string): Promise<File[]> {
  const files = await File.findAll({ where: { holdingId } })
  return files
    .filter(isAudioFile)
    .sort((a, b) => ((a.get('trackIndex') as number) ?? 0) - ((b.get('trackIndex') as number) ?? 0) || String(a.get('path')).localeCompare(String(b.get('path'))))
}

/** Changes when any input file is replaced, re-encoded, re-ordered, added or removed. */
export function inputKeyFor(textFile: File, audioFiles: File[]): string {
  const h = createHash('sha256')
  for (const f of [textFile, ...audioFiles]) {
    const mtime = f.get('mtime') as Date | null
    h.update(`${f.get('id')}\0${f.get('size') ?? ''}\0${mtime ? new Date(mtime).getTime() : ''}\0${f.get('contentHash') ?? ''}\n`)
  }
  return h.digest('hex')
}

export interface Inputs {
  textFile: File
  audioHolding: Holding
  audioFiles: File[]
  language: string
}

/**
 * The ebook file and audiobook of a work to align. Either can be given; otherwise the first
 * EPUB and the first audiobook with audio files are used.
 */
export async function pickInputs(workId: string, choice: { textFileId?: string; audioHoldingId?: string; language?: string } = {}): Promise<Inputs> {
  const editions = await Edition.findAll({
    where: { workId, format: { [Op.in]: ['ebook', 'audiobook'] } },
    include: [{ model: Holding, as: 'holdings', include: [{ model: File, as: 'files' }] }],
    order: [['createdAt', 'ASC']]
  })
  const holdings = (format: string) => editions.filter((e) => e.get('format') === format).flatMap((e) => (e.get('holdings') as Holding[]) ?? [])
  const epubs = holdings('ebook').flatMap((h) => ((h.get('files') as File[]) ?? []).filter(isEpubFile))
  const textFile = choice.textFileId ? epubs.find((f) => f.get('id') === choice.textFileId) : epubs[0]
  if (!textFile) throw new Error(choice.textFileId ? 'That file is not an EPUB of this book' : 'This book has no EPUB to read along with')
  const audio = holdings('audiobook').filter((h) => ((h.get('files') as File[]) ?? []).some(isAudioFile))
  const audioHolding = choice.audioHoldingId ? audio.find((h) => h.get('id') === choice.audioHoldingId) : audio[0]
  if (!audioHolding) throw new Error(choice.audioHoldingId ? 'That holding is not an audiobook of this book' : 'This book has no audiobook files to read along with')
  const audioEdition = editions.find((e) => ((e.get('holdings') as Holding[]) ?? []).includes(audioHolding))
  const textEdition = editions.find((e) => ((e.get('holdings') as Holding[]) ?? []).some((h) => ((h.get('files') as File[]) ?? []).includes(textFile)))
  const language = normalizeLanguage(choice.language || (textEdition?.get('language') as string) || (audioEdition?.get('language') as string))
  return { textFile, audioHolding, audioFiles: await audioFilesOf(audioHolding.get('id') as string), language }
}

const ISO_639_2: Record<string, string> = {
  eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', por: 'pt', rus: 'ru', pol: 'pl', dut: 'nl', nld: 'nl',
  cat: 'ca', ara: 'ar', chi: 'zh', zho: 'zh', jpn: 'ja', swe: 'sv', nor: 'no', dan: 'da', fin: 'fi', ice: 'is', isl: 'is', arm: 'hy', hye: 'hy'
}
const NAMES: Record<string, string> = { english: 'en', french: 'fr', german: 'de', spanish: 'es', italian: 'it', portuguese: 'pt', russian: 'ru', dutch: 'nl', polish: 'pl', japanese: 'ja', chinese: 'zh' }

/** A BCP 47 tag from what metadata tends to hold: "en-GB", "eng" or "English". */
export function normalizeLanguage(value: string | null | undefined): string {
  const v = (value ?? '').trim()
  if (/^[a-z]{2}(-[a-z0-9]{2,8})*$/i.test(v)) return v
  const lower = v.toLowerCase()
  return ISO_639_2[lower] ?? NAMES[lower] ?? 'en'
}
