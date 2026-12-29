import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { zipSync, type Zippable } from 'fflate'

/**
 * Writes a CBZ from page image files and a ComicInfo.xml, if there is one. Reads every page into memory, so it
 * is run through offload(), off the thread that answers requests.
 */
export function packCbz(target: string, comicInfoXml: string | null, pages: string[]) {
  const entries: Zippable = comicInfoXml === null ? {} : { 'ComicInfo.xml': new TextEncoder().encode(comicInfoXml) }
  // Pages are already compressed images, so they're stored as they are.
  for (const p of pages) entries[path.basename(p)] = [readFileSync(p), { level: 0 }]
  // Written beside the target and moved into place, so a scan never sees half a file.
  const temp = `${target}.biblionox-partial`
  writeFileSync(temp, zipSync(entries))
  renameSync(temp, target)
}
