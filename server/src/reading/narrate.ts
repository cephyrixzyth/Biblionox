import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Sequelize } from 'sequelize'
import { freeName, targetLibrary, templateValues } from '../acquisition/import.js'
import { probe, tool, toM4b } from '../acquisition/media.js'
import { bookOf, loadWork } from '../acquisition/wanted.js'
import { DEFAULT_TEMPLATE, renderTemplate, safeSegment } from '../housekeeping/template.js'
import type { JobQueue } from '../jobs/queue.js'
import { pathHash } from '../library/paths.js'
import { Edition, File, Holding, Library, Narration, Work } from '../model/index.js'
import { chunkText, epubChapters, type Chapter } from './epub-text.js'
import { speechConfig, synthesize, type SpeechConfig } from './speech.js'

export const NARRATE_JOB = 'reading.narrate'

interface Payload extends Record<string, unknown> {
  narrationId: string
}

interface Plan {
  chapters: { title: string; pieces: string[] }[]
  total: number
}

const workRoot = () => path.join(process.env.CACHE_DIR || path.join(os.tmpdir(), 'biblionox-cache'), 'narrations')
const dirOf = (id: string) => path.join(workRoot(), id)
const pieceFile = (dir: string, c: number, k: number, format: string) => path.join(dir, `c${String(c + 1).padStart(4, '0')}-p${String(k + 1).padStart(5, '0')}.${format}`)

/** The chapters and the pieces each is spoken in. Worked out again in each stage from the file, so nothing big is stored. */
export function planOf(chapters: Chapter[], language: string, max = Number(process.env.TTS_CHUNK_CHARS ?? 1500)): Plan {
  const list = chapters.map((c) => ({ title: c.title, pieces: chunkText(c.text, language, max) })).filter((c) => c.pieces.length)
  return { chapters: list, total: list.reduce((n, c) => n + c.pieces.length, 0) }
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
          const plan = planOf(epubChapters(filePath), language)
          if (!plan.total) throw new Error('This book has no text to read')
          const dir = dirOf(row.get('id') as string)
          mkdirSync(dir, { recursive: true })
          let done = 0
          for (const [ci, chapter] of plan.chapters.entries()) {
            for (const [ki, piece] of chapter.pieces.entries()) {
              if (ctx.signal.aborted) return
              const out = pieceFile(dir, ci, ki, c.format)
              if (!existsSync(out) || statSync(out).size === 0) {
                const audio = await speakWithRetry(c, piece, row.get('voice') as string, row.get('speed') as number, ctx.signal)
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
          const { filePath, language } = await sourceOf(row)
          const plan = planOf(epubChapters(filePath), language)
          const dir = dirOf(row.get('id') as string)
          const files: string[] = []
          const chapters: { title: string; durationSec: number }[] = []
          for (const [ci, chapter] of plan.chapters.entries()) {
            let seconds = 0
            for (const ki of chapter.pieces.keys()) {
              const f = pieceFile(dir, ci, ki, c.format)
              if (!existsSync(f)) throw new Error('A spoken piece is missing; run the job again')
              seconds += (await probe(f))?.durationSec ?? 0
              files.push(f)
            }
            chapters.push({ title: chapter.title, durationSec: seconds })
          }
          const work = await loadWork(row.get('workId') as string)
          if (!work) throw new Error('The book was removed from the library')
          const book = bookOf(work)
          const out = path.join(dir, 'book.m4b')
          await toM4b({ files, out, title: book.title, authors: book.authors, narrator: `${row.get('voice')} (synthetic voice)`, year: book.year ? String(book.year) : undefined, chapters, bitrate: process.env.TTS_BITRATE || '64k' })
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
          try {
            renameSync(made, to)
          } catch {
            // Across drives: copy; the working folder is removed below.
            copyFileSync(made, to)
          }
          const durationSec = (await probe(to))?.durationSec ?? null
          const holding = await sequelize.transaction(async (transaction) => {
            const edition = await Edition.create({ workId: work.get('id'), format: 'audiobook', language: work.get('language') ?? null, durationSec }, { transaction })
            const h = await Holding.create({ kind: 'local', libraryId: library?.get('id') ?? null, folder, editionId: edition.get('id') }, { transaction })
            await File.create({ holdingId: h.get('id'), path: to, pathHash: pathHash(to), size: statSync(to).size, mime: 'audio/mp4', durationSec, mtime: new Date() }, { transaction })
            return h
          })
          await row.update({ status: 'ready', stage: null, progress: 1, holdingId: holding.get('id') })
          rmSync(dir, { recursive: true, force: true })
          await ctx.progress(1)
        }
      }
    ]
  })

}

/** Starts a narration of one EPUB file. */
export async function startNarration(queue: JobQueue, input: { workId: string; textFileId: string; voice: string; speed: number; userId: string }) {
  const row = await Narration.create({ ...input, status: 'queued', progress: 0, createdBy: input.userId })
  const job = await queue.enqueue(NARRATE_JOB, { narrationId: row.get('id') })
  await row.update({ jobId: job.get('id') })
  return row
}

export function removeNarrationFiles(id: string) {
  rmSync(dirOf(id), { recursive: true, force: true })
}

