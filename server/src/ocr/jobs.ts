import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Sequelize } from 'sequelize'
import { accessFor, canSeeFile } from '../auth/access.js'
import type { JobQueue } from '../jobs/queue.js'
import { File, User } from '../model/index.js'
import { fullTextEnabled, indexFile } from '../search/indexer.js'
import { isPdf, MAX_OCR_PAGES, MAX_OCR_TEXT, MAX_PDF_BYTES, ocrFile, ocrSections, PDF_OCR_JOB, pdfInputKey, pdfOcrDirectory, pdfOcrRecord } from './store.js'

export interface PdfOcrOptions {
  directory: string
  worker?: PdfOcrWorker
}

export type PdfOcrWorker = (args: { input: string; pdf: string; language: string; signal: AbortSignal }) => Promise<{ pages: number; text: string }>

const execute = promisify(execFile)

async function run(command: string, args: string[], signal: AbortSignal, label: string, timeout: number) {
  try {
    return (await execute(command, args, { signal, timeout, maxBuffer: MAX_OCR_TEXT, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } })).stdout
  } catch (error) {
    signal.throwIfAborted()
    const detail = error as { code?: string | number; stderr?: string; killed?: boolean }
    if (detail.code === 'ENOENT') throw new Error(`The PDF OCR worker is missing ${command}`, { cause: error })
    if (detail.killed) throw new Error(`${label} timed out`, { cause: error })
    const pages = [...new Set(String(detail.stderr ?? '').match(/\bpage\s+\d{1,4}\b/gi) ?? [])].slice(0, 10)
    throw new Error(`${label} failed${pages.length ? ` (${pages.join(', ')})` : ''}`, { cause: error })
  }
}

const builtInWorker: PdfOcrWorker = async ({ input, pdf, language, signal }) => {
  const info = await run('pdfinfo', [input], signal, 'PDF inspection', 30_000)
  const pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1])
  if (!Number.isSafeInteger(pages) || pages < 1 || pages > MAX_OCR_PAGES) throw new Error(`The PDF must contain 1–${MAX_OCR_PAGES} pages`)
  await run('ocrmypdf', ['--skip-text', '--jobs', '1', '--tesseract-timeout', '120', '-l', language, input, pdf], signal, 'PDF OCR', 30 * 60_000)
  const text = await run('pdftotext', ['-layout', pdf, '-'], signal, 'PDF text extraction', 120_000)
  return { pages, text }
}

export function configuredPdfOcr(): PdfOcrOptions {
  return { directory: pdfOcrDirectory(), worker: process.env.PDF_OCR_ENABLED === '1' ? builtInWorker : undefined }
}

export interface PdfOcrPayload extends Record<string, unknown> {
  fileId: string
  sourceKey: string
  requestedBy: string
  language: string
}

export function definePdfOcrJobs(queue: JobQueue, sequelize: Sequelize, options: PdfOcrOptions) {
  const worker = options.worker
  if (!worker) return
  queue.define<PdfOcrPayload, { pages?: number; passages?: number }>(PDF_OCR_JOB, {
    maxAttempts: 1,
    stages: [{
      name: 'recognize',
      async run(ctx) {
        const { fileId, sourceKey, requestedBy, language } = ctx.payload
        async function checkedSource() {
          const [user, file, { pointer }] = await Promise.all([User.findByPk(requestedBy), File.findByPk(fileId), pdfOcrRecord(fileId)])
          if (!user || user.get('disabled') || user.get('kidsMode') || user.get('role') !== 'admin' || !file || !(await canSeeFile(await accessFor(user), fileId))) {
            throw new Error('The selected PDF is no longer accessible')
          }
          if (pointer?.jobId !== ctx.jobId || !isPdf(file) || (await pdfInputKey(file)) !== sourceKey) throw new Error('The source PDF changed')
          return file
        }
        const source = await checkedSource()
        const destination = path.dirname(ocrFile(options.directory, ctx.jobId, 'searchable.pdf'))
        await mkdir(options.directory, { recursive: true })
        // An interrupted job can be replayed. Build in a private directory before publishing.
        const pending = await mkdtemp(path.join(options.directory, `.${ctx.jobId}-`))
        let published = false
        try {
          const pdf = path.join(pending, 'searchable.pdf')
          const result = await worker({ input: path.resolve(source.get('path') as string), pdf, language, signal: ctx.signal })
          ctx.signal.throwIfAborted()
          const output = await stat(pdf)
          if (!output.isFile() || output.size < 5 || output.size > 2 * MAX_PDF_BYTES) throw new Error('The searchable PDF is missing or too large')
          const handle = await open(pdf)
          try {
            const header = Buffer.alloc(5)
            await handle.read(header, 0, 5, 0)
            if (header.toString('ascii') !== '%PDF-') throw new Error('The OCR worker did not return a PDF')
          } finally {
            await handle.close()
          }
          if (!Number.isSafeInteger(result.pages) || result.pages < 1 || result.pages > MAX_OCR_PAGES || Buffer.byteLength(result.text) > MAX_OCR_TEXT) {
            throw new Error('The OCR result exceeded its page or text limit')
          }
          const sections = ocrSections(result.text)
          if (!sections.length) throw new Error('No searchable text was found')
          await writeFile(path.join(pending, 'text.txt'), result.text, { mode: 0o600 })
          const file = await checkedSource()
          ctx.signal.throwIfAborted()
          await rm(destination, { recursive: true, force: true })
          await rename(pending, destination)
          published = true
          ctx.state.pages = result.pages
          if (await fullTextEnabled()) ctx.state.passages = (await indexFile(sequelize, file, { sections, signal: ctx.signal })).passages
          ctx.signal.throwIfAborted()
        } catch (err) {
          if (published) await rm(destination, { recursive: true, force: true })
          throw err
        } finally {
          await rm(pending, { recursive: true, force: true })
        }
      }
    }]
  })
}
