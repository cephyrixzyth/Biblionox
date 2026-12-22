import { existsSync } from 'node:fs'
import { cp, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'

// Putting a finished file or folder where it belongs, without holding up the server and without
// a half-made copy ever carrying the real name. Scans skip the partial name (see hiddenName).

/** The name a copy is built under, so a half-made copy is never taken for the book. */
export const partialName = (to: string) => `${to}.biblionox-partial`

/** Copies a file or folder to `to`, which only appears once the copy is whole. */
export async function copyIntoPlace(from: string, to: string) {
  await mkdir(path.dirname(to), { recursive: true })
  if (existsSync(to)) throw Object.assign(new Error(`Something is already at ${to}`), { code: 'EEXIST' })
  const tmp = partialName(to)
  await rm(tmp, { recursive: true, force: true })
  try {
    await cp(from, tmp, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
  } catch (err) {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }
  await rename(tmp, to)
}

/** Moves a file or folder. A move across drives is a copy that can take minutes, then a delete. */
export async function moveIntoPlace(from: string, to: string) {
  await mkdir(path.dirname(to), { recursive: true })
  try {
    await rename(from, to)
  } catch (err) {
    // Across drives a rename fails. After a crash, "to exists" always means "fully copied".
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    await copyIntoPlace(from, to)
    await rm(from, { recursive: true, force: true })
  }
}
