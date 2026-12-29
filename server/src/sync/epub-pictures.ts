import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { unzipSync, zipSync, type Zippable } from 'fflate'

/**
 * Takes the big pictures out of an EPUB and puts smaller ones back. Both read a whole book at
 * once, so they run on the helper thread (see jobs/offload.ts).
 */

/** Pictures smaller than this aren't worth the trouble. */
const WORTH_IT = 60 * 1024
const PICTURE = /\.(jpe?g|png)$/i

const outName = (name: string) => `${createHash('sha1').update(name).digest('hex')}${path.posix.extname(name).toLowerCase()}`

/** Writes the big pictures of a book into a folder, and gives the names of the files. */
export function takePictures(epub: string, dir: string): string[] {
  const found = unzipSync(readFileSync(epub), { filter: (f) => PICTURE.test(f.name) && f.originalSize > WORTH_IT })
  const names: string[] = []
  for (const [name, data] of Object.entries(found)) {
    // The names in a book are its own business: on disk each picture gets one made here.
    writeFileSync(path.join(dir, `in-${outName(name)}`), data)
    names.push(outName(name))
  }
  return names
}

/** The book with the pictures that came out smaller in place of its own; false when none did. */
export function putPictures(epub: string, dir: string, target: string): boolean {
  const files = unzipSync(readFileSync(epub))
  let changed = false
  const out: Zippable = {}
  // The mimetype entry must come first and be stored as it is.
  if (files.mimetype) out.mimetype = [files.mimetype, { level: 0 }]
  for (const [name, data] of Object.entries(files)) {
    if (name === 'mimetype' || name.endsWith('/')) continue
    const made = PICTURE.test(name) ? path.join(dir, `out-${outName(name)}`) : null
    const small = made && existsSync(made) ? new Uint8Array(readFileSync(made)) : null
    if (small && small.length > 0 && small.length < data.length) {
      out[name] = [small, { level: 0 }]
      changed = true
    } else out[name] = [data, { level: /\.(jpe?g|png|gif|webp|woff2?|mp3|mp4|m4a)$/i.test(name) ? 0 : 6 }]
  }
  if (changed) writeFileSync(target, zipSync(out))
  return changed
}
