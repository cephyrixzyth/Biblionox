import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { ORIGINALS_DIR } from '../audio/tools.js'
import { pathHash } from '../library/paths.js'
import { File } from '../model/index.js'
import { mimeOf } from '../library/media-types.js'
import { partialName } from '../library/place.js'

export const mimeFor = (file: string) => mimeOf(file) ?? 'application/octet-stream'

/**
 * Moves a file, copying when the two places are on different disks. The copy is built under the
 * partial name, so a half-made file never carries the real name (scans skip the partial name).
 */
export async function moveFile(from: string, to: string) {
  try {
    await rename(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    const partial = partialName(to)
    try {
      await copyFile(from, partial)
      await rename(partial, to)
    } catch (copyErr) {
      await rm(partial, { force: true }).catch(() => undefined)
      throw copyErr
    }
    await rm(from, { force: true })
  }
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

/** Puts a file in its folder's originals folder (as the audio tools do) and says where it went. */
export async function putAside(file: string, into?: string | null): Promise<string> {
  // A run that replaces several files of one book keeps them together: it passes the folder back in.
  const dir = into && path.dirname(path.dirname(into)) === path.dirname(file) ? into : path.join(path.dirname(file), ORIGINALS_DIR, stamp())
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
 * Puts `result` at `target` in place of `original`. The new file is brought next to its place
 * first (the slow part when the staging folder is on another disk), and only then is the old one
 * set aside or removed, so a copy that fails leaves the book exactly as it was.
 */
export async function swapIn(original: string, result: string, target: string, keepOriginal: boolean, originalsInto?: string | null): Promise<string | null> {
  const incoming = partialName(target)
  await rm(incoming, { force: true })
  await moveFile(result, incoming)
  let originalsDir: string | null = null
  try {
    if (existsSync(original)) {
      if (keepOriginal) originalsDir = await putAside(original, originalsInto)
      else if (target !== original) await rm(original, { force: true })
    }
    await rename(incoming, target)
  } catch (err) {
    await rm(incoming, { force: true }).catch(() => undefined)
    // The old file goes back if it was set aside and nothing took its place.
    if (originalsDir && !existsSync(original)) await rename(path.join(originalsDir, path.basename(original)), original).catch(() => undefined)
    throw err
  }
  return originalsDir
}

/**
 * Puts what Noctiflux made in the place of a library file. The book, its progress, highlights and
 * details stay as they are: only the file row's path, size and type change. The old file goes to
 * the originals folder unless keepOriginal is false.
 */
export async function replaceLibraryFile(file: File, result: string, keepOriginal: boolean) {
  const original = file.get('path') as string
  const target = targetFor(original, result)
  const originalsDir = await swapIn(original, result, target, keepOriginal)
  const info = await stat(target)
  file.set({ path: target, pathHash: pathHash(target), size: info.size, mtime: info.mtime, mime: mimeFor(target), contentHash: null })
  await file.save()
  return { path: target, size: info.size, originalsDir }
}

/** The same for a file in the inbox, which has no library row yet. */
export async function replaceInboxFile(original: string, result: string) {
  const target = targetFor(original, result)
  const originalsDir = await swapIn(original, result, target, true)
  return { path: target, size: (await stat(target)).size, originalsDir }
}
