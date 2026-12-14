import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Transaction } from 'sequelize'
import { File, Job, Setting } from '../model/index.js'
import type { Section } from '../search/text.js'

export const PDF_OCR_JOB = 'pdf.ocr'
export const MAX_PDF_BYTES = 100 * 1024 * 1024
export const MAX_OCR_TEXT = 4 * 1024 * 1024
export const MAX_OCR_PAGES = 300
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const pdfOcrDirectory = () => path.resolve(process.env.PDF_OCR_DIR || 'data/ocr')
export const pdfOcrSetting = (fileId: string) => `pdf.ocr.${fileId}`

export interface PdfOcrPointer {
  jobId: string
  promoted: boolean
}

export const isPdf = (file: File) => /\.pdf$/i.test(file.get('path') as string)
export const ocrFile = (directory: string, jobId: string, name: 'searchable.pdf' | 'text.txt') => {
  if (!UUID.test(jobId)) throw new Error('Invalid OCR job')
  return path.join(directory, jobId, name)
}

export async function pdfInputKey(file: File) {
  const source = file.get('path') as string
  const statInfo = await stat(source)
  if (!statInfo.isFile() || statInfo.size === 0 || statInfo.size > MAX_PDF_BYTES) throw new Error('The PDF must be a file no larger than 100 MB')
  return createHash('sha256').update(JSON.stringify([source, statInfo.size, statInfo.mtimeMs, statInfo.ctimeMs])).digest('hex')
}

export function ocrPointer(row: Setting | null): PdfOcrPointer | null {
  if (!row) return null
  const value = JSON.parse(String(row.get('value') || 'null')) as PdfOcrPointer | null
  return value && UUID.test(value.jobId) ? value : null
}

export async function pdfOcrRecord(fileId: string, transaction?: Transaction) {
  const row = await Setting.findByPk(pdfOcrSetting(fileId), { transaction, ...(transaction && { lock: transaction.LOCK.UPDATE }) })
  const pointer = ocrPointer(row)
  const job = pointer ? await Job.findByPk(pointer.jobId, { transaction }) : null
  return { row, pointer, job }
}

export async function artifactIsCurrent(file: File, job: Job, directory: string) {
  if (job.get('type') !== PDF_OCR_JOB || job.get('status') !== 'done') return false
  const payload = job.get('payload') as { fileId: string; sourceKey: string }
  if (payload.fileId !== file.get('id')) return false
  try {
    return payload.sourceKey === (await pdfInputKey(file)) && (await stat(ocrFile(directory, job.get('id') as string, 'searchable.pdf'))).size > 0
  } catch {
    return false
  }
}

export function ocrSections(text: string): Section[] {
  return text.split('\f').flatMap((part, i) => {
    const clean = part.trim()
    return clean ? [{ href: `page:${i + 1}`, chapter: null, text: clean }] : []
  })
}

export async function storedOcrSections(file: File, directory = pdfOcrDirectory()): Promise<Section[]> {
  const { job } = await pdfOcrRecord(file.get('id') as string)
  if (!job || !(await artifactIsCurrent(file, job, directory))) return []
  return ocrSections(await readFile(ocrFile(directory, job.get('id') as string, 'text.txt'), 'utf8'))
}
