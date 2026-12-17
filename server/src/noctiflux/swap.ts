import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { ORIGINALS_DIR } from '../audio/tools.js'
import { pathHash } from '../library/paths.js'
import { File } from '../model/index.js'

const MIME: Record<string, string> = {
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
  mobi: 'application/x-mobipocket-ebook',
  azw3: 'application/vnd.amazon.ebook',
  cbz: 'application/vnd.comicbook+zip',
  cbr: 'application/vnd.comicbook-rar',
  cb7: 'application/x-cb7',
  mp3: 'audio/mpeg',
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg'
}

export const mimeFor = (file: string) => MIME[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream'

/** Moves a file, copying when the two places are on different disks. */
export async function moveFile(from: string, to: string) {
  try {
    await rename(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    await copyFile(from, to)
    await rm(from, { force: true })
  }
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

/** Puts a file in its folder's originals folder (as the audio tools do) and says where it went. */
export async function putAside(file: string): Promise<string> {
  const dir = path.join(path.dirname(file), ORIGINALS_DIR, stamp())
  await mkdir(dir, { recursive: true })
  await moveFile(file, path.join(dir, path.basename(file)))
  return dir
}

/** A free name next to the original for the new file: "Book.epub", else "Book (converted).epub". */
function targetFor(original: string, result: string) {
  const ext = path.extname(result).toLowerCase() || path.extname(original)
  const base = path.join(path.dirname(original), path.basename(original, path.extname(original)))
  const plain = base + ext
  if (plain === original || !existsSync(plain)) return plain
  for (let i = 1; i < 100; i++) {
    const next = `${base} (converted${i > 1 ? ` ${i}` : ''})${ext}`
    if (!existsSync(next)) return next
  }
  throw new Error('No free file name for the converted book')
}

/**
 * Puts what Noctiflux made in the place of a library file. The book, its progress, highlights and
 * details stay as they are: only the file row's path, size and type change. The old file goes to
 * the originals folder unless keepOriginal is false.
 */
export async function replaceLibraryFile(file: File, result: string, keepOriginal: boolean) {
  const original = file.get('path') as string
  const target = targetFor(original, result)
  let originalsDir: string | null = null
  if (existsSync(original)) {
    if (keepOriginal) originalsDir = await putAside(original)
    else if (target !== original) await rm(original, { force: true })
  }
  await moveFile(result, target)
  const info = await stat(target)
  file.set({ path: target, pathHash: pathHash(target), size: info.size, mtime: info.mtime, mime: mimeFor(target), contentHash: null })
  await file.save()
  return { path: target, size: info.size, originalsDir }
}

/** The same for a file in the inbox, which has no library row yet. */
export async function replaceInboxFile(original: string, result: string) {
  const target = targetFor(original, result)
  const originalsDir = existsSync(original) ? await putAside(original) : null
  await moveFile(result, target)
  return { path: target, size: (await stat(target)).size, originalsDir }
}
