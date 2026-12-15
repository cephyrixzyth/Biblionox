import { stat } from 'node:fs/promises'
import { Op, type Sequelize } from 'sequelize'
import type { JobQueue } from '../jobs/queue.js'
import { BookText, BookTextFile, Edition, File, Holding, Job, Setting } from '../model/index.js'
import { isPdf, pdfOcrSetting, storedOcrSections } from '../ocr/store.js'
import { extOf, normalise, readSections, type Section, TEXT_FORMATS, toPassages } from './text.js'

export const SEARCH_INDEX_JOB = 'search.index'
const EVERY = 6 * 3_600_000
/** How long to wait after a run that broke off, so a lasting fault doesn't keep the server busy. */
const AFTER_ERROR = 10 * 60_000
/** Files read per job run; the job queues itself again straight away while more are waiting. */
const PER_RUN = 50
/** A huge book is cut here, so one file can't fill the database. */
const MAX_PASSAGES = 6000
export const FULL_TEXT_SETTING = 'search.fullText'

export async function fullTextEnabled() {
  return (await Setting.findByPk(FULL_TEXT_SETTING))?.get('value') !== 'off'
}

const sameTime = (a: Date | null | undefined, b: Date | null | undefined) => (a ? new Date(a).getTime() : 0) === (b ? new Date(b).getTime() : 0)

/** Whether a file is as it was when its text was read. Files the scanner saw carry their size and time; others are looked at on disk. */
async function unchanged(f: File, t: BookTextFile): Promise<boolean> {
  let mtime = f.get('mtime') as Date | null
  let size = f.get('size') as number | null
  if (mtime == null || size == null) {
    try {
      const info = await stat(f.get('path') as string)
      mtime ??= info.mtime
      size ??= info.size
    } catch {
      // Still missing: nothing new to read until the file comes back or the row changes.
      return t.get('status') === 'failed'
    }
  }
  return sameTime(t.get('mtime') as Date, mtime) && Number(t.get('size') ?? 0) === Number(size ?? 0)
}

/** Files whose text is missing or older than the file, oldest id first. */
export async function filesToIndex(limit: number): Promise<File[]> {
  const out: File[] = []
  let after = ''
  for (;;) {
    const page = await File.findAll({ where: after ? { id: { [Op.gt]: after } } : {}, attributes: ['id', 'path', 'size', 'mtime', 'holdingId'], order: [['id', 'ASC']], limit: 500 })
    if (!page.length) return out
    after = page[page.length - 1].get('id') as string
    const pdfs = page.filter(isPdf)
    const ocr = new Set((pdfs.length ? await Setting.findAll({ where: { key: { [Op.in]: pdfs.map((f) => pdfOcrSetting(f.get('id') as string)) } }, attributes: ['key'] }) : []).map((s) => s.get('key')))
    const readable = page.filter((f) => TEXT_FORMATS.includes(extOf(f.get('path') as string)) || ocr.has(pdfOcrSetting(f.get('id') as string)))
    if (!readable.length) continue
    const done = new Map((await BookTextFile.findAll({ where: { fileId: { [Op.in]: readable.map((f) => f.get('id') as string) } } })).map((t) => [t.get('fileId') as string, t]))
    for (const f of readable) {
      const t = done.get(f.get('id') as string)
      if (t && (await unchanged(f, t))) continue
      out.push(f)
      if (out.length >= limit) return out
    }
  }
}

/** Reads one file and stores its passages, replacing any older ones. */
export async function indexFile(sequelize: Sequelize, file: File, options: { sections?: Section[]; signal?: AbortSignal; storeError?: string } = {}): Promise<{ passages: number; status: string }> {
  const fileId = file.get('id') as string
  const holding = await Holding.findByPk(file.get('holdingId') as string, { include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] })
  const workId = (holding?.get('edition') as Edition | undefined)?.get('workId') as string | undefined
  if (!workId) return { passages: 0, status: 'skipped' }
  let status = 'done'
  let error: string | null = null
  let passages: ReturnType<typeof toPassages> = []
  let mtime = file.get('mtime') as Date | null
  let size = file.get('size') as number | null
  try {
    const info = await stat(file.get('path') as string)
    mtime ??= info.mtime
    size ??= info.size
    if (options.storeError) throw new Error(options.storeError)
    passages = toPassages(options.sections ?? (isPdf(file) ? await storedOcrSections(file) : await readSections(file.get('path') as string))).slice(0, MAX_PASSAGES)
    if (!passages.length) status = 'empty'
  } catch (err) {
    status = 'failed'
    error = (err as Error).message.slice(0, 500)
  }
  await sequelize.transaction(async (transaction) => {
    options.signal?.throwIfAborted()
    const existing = await BookTextFile.findOne({ where: { fileId }, transaction })
    const row = existing ?? BookTextFile.build({ fileId })
    row.set({ workId, mtime, size, status, error, passages: passages.length, indexedAt: new Date() })
    await row.save({ transaction })
    const textFileId = row.get('id') as string
    if (existing) await BookText.destroy({ where: { textFileId }, transaction })
    for (let i = 0; i < passages.length; i += 200) {
      await BookText.bulkCreate(
        passages.slice(i, i + 200).map((p) => ({ textFileId, workId, seq: p.seq, href: p.href?.slice(0, 500) ?? null, chapter: p.chapter?.slice(0, 500) ?? null, text: p.text, norm: normalise(p.text) })),
        { transaction }
      )
    }
    options.signal?.throwIfAborted()
  })
  return { passages: passages.length, status }
}

/** Indexes one file. One whose text can't be stored is recorded as failed, so it isn't picked again until it changes. */
async function indexOrRecord(sequelize: Sequelize, file: File, signal: AbortSignal): Promise<{ status: string }> {
  try {
    return await indexFile(sequelize, file, { signal })
  } catch (err) {
    if (signal.aborted) throw err
    const error = (err as Error).message.slice(0, 500)
    return await indexFile(sequelize, file, { signal, storeError: error })
  }
}

/**
 * "search.index": reads the text of new and changed ebooks so search can look inside them.
 * Runs every six hours, and again straight away while files are still waiting.
 */
export function defineSearchJobs(queue: JobQueue, sequelize: Sequelize, options: { reschedule?: boolean } = {}) {
  queue.define<Record<string, never>, { indexed?: number; failed?: number; more?: boolean }>(SEARCH_INDEX_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'index',
        async run(ctx) {
          let wait = AFTER_ERROR
          try {
            if (!(await fullTextEnabled())) {
              wait = EVERY
              return
            }
            const files = await filesToIndex(PER_RUN + 1)
            const more = files.length > PER_RUN
            let indexed = 0
            let failed = 0
            for (const [n, f] of files.slice(0, PER_RUN).entries()) {
              if (ctx.signal.aborted) break
              const r = await indexOrRecord(sequelize, f, ctx.signal)
              if (r.status === 'failed') failed++
              else indexed++
              await ctx.progress((n + 1) / Math.min(PER_RUN, files.length))
            }
            Object.assign(ctx.state, { indexed, failed, more })
            wait = more ? 1_000 : EVERY
          } finally {
            if (options.reschedule !== false) await queue.enqueue(SEARCH_INDEX_JOB, {}, { runAfter: new Date(Date.now() + wait) })
          }
        }
      }
    ]
  })
}

/** Makes sure one indexing run is waiting; called at startup. */
export async function scheduleSearchIndex(queue: JobQueue) {
  const waiting = await Job.count({ where: { type: SEARCH_INDEX_JOB, status: ['queued', 'running', 'paused'] } })
  if (!waiting) await queue.enqueue(SEARCH_INDEX_JOB, {}, { runAfter: new Date(Date.now() + 45_000) })
}

/** Asks for a run now (after a scan, or from the admin page) unless one is already due. */
export async function indexSoon(queue: JobQueue) {
  const queued = await Job.findOne({ where: { type: SEARCH_INDEX_JOB, status: 'queued' } })
  if (queued) {
    if (new Date(queued.get('runAfter') as Date).getTime() > Date.now()) await Job.update({ runAfter: new Date() }, { where: { id: queued.get('id') } })
    return
  }
  const running = await Job.count({ where: { type: SEARCH_INDEX_JOB, status: 'running' } })
  if (!running) await queue.enqueue(SEARCH_INDEX_JOB, {})
}
