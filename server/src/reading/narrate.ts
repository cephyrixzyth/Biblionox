import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { say } from '../i18n/index.js'
import { moveIntoPlace } from '../library/place.js'
import type { Sequelize } from 'sequelize'
import { freeName, targetLibrary, templateValues } from '../acquisition/import.js'
import { probe, tool, toM4b } from '../acquisition/media.js'
import { bookOf, loadWork } from '../acquisition/wanted.js'
import { DEFAULT_TEMPLATE, renderTemplate, safeSegment } from '../housekeeping/template.js'
import type { JobQueue } from '../jobs/queue.js'
import { pathHash } from '../library/paths.js'
import { applyPronunciations, type PronunciationRule } from '@biblionox/api-client'
import { pronunciationsFor } from '../library/pronunciations.js'
import { publish } from '../notify/index.js'
import { Edition, File, Holding, Library, Narration, Work } from '../model/index.js'
import { epubChapters, narrationPieces, PAUSE_MS, type Chapter, type Piece } from './epub-text.js'
import { scriptOf, type Part } from './speakers.js'
import { speechConfig, synthesize, type SpeechConfig } from './speech.js'

export const NARRATE_JOB = 'reading.narrate'

interface Payload extends Record<string, unknown> {
  narrationId: string
}

interface Plan {
  chapters: { title: string; pieces: Piece[] }[]
  total: number
}

const workRoot = () => path.join(process.env.CACHE_DIR || path.join(os.tmpdir(), 'biblionox-cache'), 'narrations')
const dirOf = (id: string) => path.join(workRoot(), id)
const pieceFile = (dir: string, c: number, k: number, format: string) => path.join(dir, `c${String(c + 1).padStart(4, '0')}-p${String(k + 1).padStart(5, '0')}.${format}`)

/** The chapters to read: the ones picked by their place in the book, else all but front matter and reference lists. */
export function chosenChapters(chapters: Chapter[], picked: number[] | null): Chapter[] {
  if (picked?.length) return chapters.filter((_, i) => picked.includes(i))
  const body = chapters.filter((c) => !c.skip)
  // A book that looks like nothing but front matter is read as it is.
  return body.length ? body : chapters
}

/** Voices for what characters say: by name, and one for everyone else who speaks. The narrator has the narration's own. */
export interface Cast {
  people: { name: string; voice: string }[]
  others: string | null
}

/** A chapter with its characters' words cut out and given their voices. */
function castPieces(chapter: Chapter, lines: Part[][], cast: Cast, language: string, max: number): Piece[] {
  // Someone is called by less of their name when the chapter with all of it isn't read.
  const isWho = (whole: string, name: string) => whole === name || ` ${whole} `.includes(` ${name} `)
  const voiceFor = (name: string) => (cast.people.find((p) => p.name === name) ?? cast.people.find((p) => isWho(p.name, name)))?.voice
  const voiceOf = (p: Part) => (p.speaker === undefined ? undefined : ((p.speaker && voiceFor(p.speaker)) || cast.others || undefined))
  const out: Piece[] = []
  let run: { voice?: string; text: string } | null = null
  const flush = (within: boolean) => {
    if (!run) return
    const pieces = narrationPieces({ text: run.text, headings: chapter.headings }, language, max)
    if (within && pieces.length) pieces[pieces.length - 1].pause = PAUSE_MS.turn
    out.push(...pieces.map((p) => (run!.voice ? { ...p, voice: run!.voice } : p)))
    run = null
  }
  for (const parts of lines) {
    parts.forEach((part, i) => {
      // A full stop left alone between two quotes is nothing to say.
      if (!/[\p{L}\p{N}]/u.test(part.text)) return
      const voice = voiceOf(part)
      if (run && run.voice !== voice) flush(i > 0)
      if (run) run.text += (i > 0 ? ' ' : '\n') + part.text
      else run = { voice, text: part.text }
    })
  }
  flush(false)
  return out
}

/** The chapters and the pieces each is spoken in, with the quiet after each. */
export function planOf(chapters: Chapter[], language: string, rules: PronunciationRule[] = [], max = Number(process.env.TTS_CHUNK_CHARS ?? 1500), cast: Cast | null = null): Plan {
  const script = cast ? scriptOf(chapters) : null
  // Pronunciations go in after the pieces are cut, so headings are still found by their own words.
  const spoken = (c: Chapter, i: number) => (cast && script ? castPieces(c, script.chapters[i], cast, language, max) : narrationPieces(c, language, max)).map((p) => ({ ...p, text: applyPronunciations(p.text, rules) }))
  const list = chapters.map((c, i) => ({ title: c.title, pieces: spoken(c, i) })).filter((c) => c.pieces.length)
  // A longer breath between chapters, and none after the last word of the book.
  for (const [i, c] of list.entries()) c.pieces[c.pieces.length - 1].pause = i < list.length - 1 ? PAUSE_MS.chapter : 0
  return { chapters: list, total: list.reduce((n, c) => n + c.pieces.length, 0) }
}

/** The plan is written down once, so a restart and the joining see the very pieces that were spoken. */
const planFile = (dir: string) => path.join(dir, 'plan.json')
const savedPlan = (dir: string): Plan | null => (existsSync(planFile(dir)) ? (JSON.parse(readFileSync(planFile(dir), 'utf8')) as Plan) : null)

const SILENCE_CODECS: Record<string, string> = { mp3: 'libmp3lame', opus: 'libopus', vorbis: 'libvorbis' }

/**
 * A file of quiet matching the spoken pieces, so they can be joined end to end with it between
 * them. Null when it can't be made: the pieces then follow each other as before.
 */
function silence(dir: string, like: string, ms: number, format: string): string | null {
  const out = path.join(dir, `quiet-${ms}.${format}`)
  if (existsSync(out)) return out
  const ffprobe = tool('ffprobe')
  const ffmpeg = tool('ffmpeg')
  if (!ffprobe || !ffmpeg) return null
  const seen = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,channels', '-of', 'json', like], { encoding: 'utf8', timeout: 30_000 })
  if (seen.status !== 0) return null
  const s = (JSON.parse(seen.stdout || '{}') as { streams?: { codec_name?: string; sample_rate?: string; channels?: number }[] }).streams?.[0]
  if (!s?.codec_name || !s.sample_rate) return null
  const source = `anullsrc=r=${Number(s.sample_rate)}:cl=${s.channels === 2 ? 'stereo' : 'mono'}`
  const made = spawnSync(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', source, '-t', String(ms / 1000), '-c:a', SILENCE_CODECS[s.codec_name] ?? s.codec_name, out], { timeout: 60_000 })
  return made.status === 0 && existsSync(out) ? out : null
}

/** The voices heard in it, always said to be synthetic. */
export function narratorOf(voice: string, plan: Plan): string {
  const all = [...new Set([voice, ...plan.chapters.flatMap((c) => c.pieces.flatMap((p) => p.voice ?? []))])]
  return all.length > 1 ? `${all.join(', ')} (synthetic voices)` : `${voice} (synthetic voice)`
}

async function load(id: string) {
  const row = await Narration.findByPk(id)
  if (!row) throw new Error('This narration was deleted')
  return row
}

async function sourceOf(row: Narration) {
  const file = await File.findByPk(row.get('textFileId') as string)
  if (!file) throw new Error('The ebook file is no longer in the library')
  const filePath = file.get('path') as string
  if (!existsSync(filePath)) throw new Error('The ebook file is missing on disk')
  const work = await Work.findByPk(row.get('workId') as string)
  return { file, filePath, language: (work?.get('language') as string | null) || 'en' }
}

const need = () => {
  const c = speechConfig()
  if (!c) throw new Error('Read-aloud voices are not set up: TTS_URL is empty')
  return c
}

async function speakWithRetry(c: SpeechConfig, text: string, voice: string, speed: number, signal: AbortSignal) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await synthesize(c, { text, voice, speed }, signal)
    } catch (err) {
      if (signal.aborted || attempt >= 3) throw err
      await new Promise((r) => setTimeout(r, 2000 * attempt))
    }
  }
}

/**
 * "reading.narrate": speaks an EPUB with the speech server, a piece at a time (saved as it goes,
 * so a restart picks up at the next piece), joins the pieces into an M4B with a chapter per
 * chapter, and adds it to the book as an audiobook copy.
 */
export function defineNarrationJobs(queue: JobQueue, sequelize: Sequelize) {
  queue.define<Payload, Record<string, unknown>>(NARRATE_JOB, {
    maxAttempts: 3,
    backoff: (n) => 60_000 * n,
    stages: [
      {
        name: 'speak',
        async run(ctx) {
          const c = need()
          const row = await load(ctx.payload.narrationId)
          await row.update({ status: 'running', stage: 'speak', error: null })
          const { filePath, language } = await sourceOf(row)
          const dir = dirOf(row.get('id') as string)
          let plan = savedPlan(dir)
          if (!plan) {
            plan = planOf(chosenChapters(epubChapters(filePath, language), row.get('chapters') as number[] | null), language, row.get('createdBy') ? await pronunciationsFor(row.get('createdBy') as string, row.get('workId') as string) : [], undefined, row.get('voices') as Cast | null)
            if (!plan.total) throw new Error('This book has no text to read')
            // Pieces from an earlier try may not match these.
            rmSync(dir, { recursive: true, force: true })
            mkdirSync(dir, { recursive: true })
            writeFileSync(planFile(dir), JSON.stringify(plan))
          }
          let done = 0
          for (const [ci, chapter] of plan.chapters.entries()) {
            for (const [ki, piece] of chapter.pieces.entries()) {
              if (ctx.signal.aborted) return
              const out = pieceFile(dir, ci, ki, c.format)
              if (!existsSync(out) || statSync(out).size === 0) {
                const audio = await speakWithRetry(c, piece.text, piece.voice ?? (row.get('voice') as string), row.get('speed') as number, ctx.signal)
                writeFileSync(`${out}.part`, audio)
                renameSync(`${out}.part`, out)
              }
              done++
              if (done % 5 === 0 || done === plan.total) {
                // Speaking is most of the work.
                await row.update({ progress: (done / plan.total) * 0.9 })
                await ctx.progress(done / plan.total)
              }
            }
          }
        }
      },
      {
        name: 'join',
        async run(ctx) {
          const c = need()
          if (!tool('ffmpeg')) throw new Error('ffmpeg is not installed')
          const row = await load(ctx.payload.narrationId)
          await row.update({ stage: 'join' })
          const dir = dirOf(row.get('id') as string)
          const plan = savedPlan(dir)
          if (!plan) throw new Error('A spoken piece is missing; run the job again')
          const quiet = new Map<number, { file: string; seconds: number } | null>()
          const files: string[] = []
          const chapters: { title: string; durationSec: number }[] = []
          for (const [ci, chapter] of plan.chapters.entries()) {
            let seconds = 0
            for (const ki of chapter.pieces.keys()) {
              const f = pieceFile(dir, ci, ki, c.format)
              if (!existsSync(f)) throw new Error('A spoken piece is missing; run the job again')
              seconds += (await probe(f))?.durationSec ?? 0
              files.push(f)
              const ms = chapter.pieces[ki].pause
              if (!ms) continue
              if (!quiet.has(ms)) {
                const made = silence(dir, f, ms, c.format)
                quiet.set(ms, made ? { file: made, seconds: (await probe(made))?.durationSec ?? ms / 1000 } : null)
              }
              const gap = quiet.get(ms)
              if (!gap) continue
              seconds += gap.seconds
              files.push(gap.file)
            }
            chapters.push({ title: chapter.title, durationSec: seconds })
          }
          const work = await loadWork(row.get('workId') as string)
          if (!work) throw new Error('The book was removed from the library')
          const book = bookOf(work)
          const out = path.join(dir, 'book.m4b')
          await toM4b({ files, out, title: book.title, authors: book.authors, narrator: narratorOf(row.get('voice') as string, plan), year: book.year ? String(book.year) : undefined, chapters, bitrate: process.env.TTS_BITRATE || '64k' })
          await ctx.progress(1)
        }
      },
      {
        name: 'file',
        async run(ctx) {
          const row = await load(ctx.payload.narrationId)
          const { file } = await sourceOf(row)
          const work = await loadWork(row.get('workId') as string)
          if (!work) throw new Error('The book was removed from the library')
          const dir = dirOf(row.get('id') as string)
          const made = path.join(dir, 'book.m4b')
          if (!existsSync(made)) throw new Error('The joined audiobook is missing; run the job again')
          // An audiobook library if there is one; otherwise next to the ebook in its library.
          const ebookHolding = await Holding.findByPk(file.get('holdingId') as string)
          let library = await targetLibrary(null, 'audiobook')
          let folder: string
          if (library) {
            const root = ((library.get('folders') as string[]) ?? [])[0]
            const book = bookOf(work)
            const template = ((library.get('settings') as { template?: string })?.template || DEFAULT_TEMPLATE).trim()
            folder = path.join(root, ...renderTemplate(template, templateValues(book, work, 'audiobook')))
          } else {
            library = ebookHolding?.get('libraryId') ? await Library.findByPk(ebookHolding.get('libraryId') as string) : null
            folder = path.dirname(file.get('path') as string)
          }
          mkdirSync(folder, { recursive: true })
          const to = freeName(folder, `${safeSegment(work.get('title') as string) || 'Audiobook'} (read aloud).m4b`)
          await moveIntoPlace(made, to)
          const durationSec = (await probe(to))?.durationSec ?? null
          const holding = await sequelize.transaction(async (transaction) => {
            const edition = await Edition.create({ workId: work.get('id'), format: 'audiobook', language: work.get('language') ?? null, durationSec }, { transaction })
            const h = await Holding.create({ kind: 'local', libraryId: library?.get('id') ?? null, folder, editionId: edition.get('id') }, { transaction })
            await File.create({ holdingId: h.get('id'), path: to, pathHash: pathHash(to), size: statSync(to).size, mime: 'audio/mp4', durationSec, mtime: new Date() }, { transaction })
            return h
          })
          await row.update({ status: 'ready', stage: null, progress: 1, holdingId: holding.get('id') })
          rmSync(dir, { recursive: true, force: true })
          await publish({ event: 'narration.ready', userIds: row.get('createdBy') ? [row.get('createdBy') as string] : [], workId: work.get('id') as string, title: say('Audiobook ready'), body: work.get('title') as string, link: `#/work/${work.get('id')}` })
          await ctx.progress(1)
        }
      }
    ]
  })

}

/** Starts a narration of one EPUB file. */
export async function startNarration(queue: JobQueue, input: { workId: string; textFileId: string; voice: string; speed: number; userId: string; chapters: number[] | null; voices?: Cast | null }) {
  const row = await Narration.create({ ...input, status: 'queued', progress: 0, createdBy: input.userId })
  const job = await queue.enqueue(NARRATE_JOB, { narrationId: row.get('id') })
  await row.update({ jobId: job.get('id') })
  return row
}

export function removeNarrationFiles(id: string) {
  rmSync(dirOf(id), { recursive: true, force: true })
}

