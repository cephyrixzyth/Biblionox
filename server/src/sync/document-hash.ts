import { createHash } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import path from 'node:path'
import { Op } from 'sequelize'
import { DocumentHash, Edition, File, Holding } from '../model/index.js'
import { md5 } from './devices.js'

/**
 * KOReader's document id: the MD5 of up to twelve 1 KiB samples taken at offsets 0, 1 KiB,
 * 4 KiB, 16 KiB ... 1 GiB, stopping at the first offset past the end of the file. The last
 * sample may be short.
 */
export async function partialMd5(filePath: string): Promise<string> {
  const fh = await open(filePath, 'r')
  try {
    const { size } = await fh.stat()
    const hash = createHash('md5')
    const buf = Buffer.alloc(1024)
    for (let i = -1; i <= 10; i++) {
      const offset = i < 0 ? 0 : 1024 * 4 ** i
      if (offset >= size) break
      const { bytesRead } = await fh.read(buf, 0, 1024, offset)
      if (!bytesRead) break
      hash.update(buf.subarray(0, bytesRead))
    }
    return hash.digest('hex')
  } finally {
    await fh.close()
  }
}

/** KOReader's alternative id: the MD5 of the file's base name. */
export const nameMd5 = (filePath: string) => md5(path.basename(filePath.replace(/\\/g, '/')))

/** Extensions KOReader opens, and so may ask about. */
export const READABLE = /\.(epub|kepub|pdf|cbz|cbr|cb7|mobi|azw3?|fb2|djvu|txt|docx?|rtf|html?)$/i

/** Computes and stores the hashes of one file, unless they're current. */
export async function hashFile(file: File): Promise<DocumentHash | null> {
  const filePath = file.get('path') as string
  let info
  try {
    info = await stat(filePath)
  } catch {
    return null
  }
  const fileId = file.get('id') as string
  const existing = await DocumentHash.findByPk(fileId)
  if (existing && Number(existing.get('size')) === info.size && (existing.get('mtime') as Date | null)?.getTime() === Math.floor(info.mtimeMs)) {
    return existing
  }
  const values = { fileId, partialMd5: await partialMd5(filePath), nameMd5: nameMd5(filePath), size: info.size, mtime: new Date(Math.floor(info.mtimeMs)) }
  if (existing) return existing.update(values)
  return DocumentHash.create(values)
}

/** Hashes every readable file that has no hash yet, or a stale one. Returns how many it hashed. */
export async function hashAllFiles(onProgress?: (done: number, total: number) => Promise<void> | void): Promise<number> {
  const files = await File.findAll({
    attributes: ['id', 'path'],
    include: [{ model: Holding, as: 'holding', attributes: [], required: true, include: [{ model: Edition, as: 'edition', attributes: [], where: { format: { [Op.in]: ['ebook', 'comic'] } } }] }]
  })
  const readable = files.filter((f) => READABLE.test(f.get('path') as string))
  let n = 0
  for (const [i, f] of readable.entries()) {
    if (await hashFile(f)) n++
    if (onProgress && i % 50 === 0) await onProgress(i, readable.length)
  }
  return n
}

/** Finds the file a KOReader document id points at, by either hashing method. */
export async function fileForDocument(document: string): Promise<{ path: string; holdingId: string } | null> {
  if (!/^[0-9a-f]{32}$/.test(document)) return null
  const hit = await DocumentHash.findOne({ where: { [Op.or]: [{ partialMd5: document }, { nameMd5: document }] } })
  if (!hit) return null
  const file = await File.findByPk(hit.get('fileId') as string, { attributes: ['path', 'holdingId'] })
  const holdingId = file?.get('holdingId') as string | undefined
  return file && holdingId ? { path: file.get('path') as string, holdingId } : null
}

/** Finds the holding a KOReader document id points at, by either hashing method. */
export async function holdingForDocument(document: string): Promise<string | null> {
  return (await fileForDocument(document))?.holdingId ?? null
}
