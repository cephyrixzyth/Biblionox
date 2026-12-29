import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { archiveFiles } from '../comics/repack.js'
import { keepEntry } from '../comics/archive-entries.js'
import { safeSegment } from '../housekeeping/template.js'
import { listZip, unzipEntry } from './zip-read.js'

/** RAR and 7z archives are held in memory while they are read. Zips are read from the disk, whatever their size. */
const MOST_IN_MEMORY = 1024 * 1024 * 1024
const MOST_FILES = 20_000
/** Fewer pictures than this are a cover and its back, not a comic. */
const LEAST_PAGES = 3

export interface Unpacked {
  files: number
  /** The archive held the pages of a comic and nothing else worth keeping. */
  comic: boolean
}

/** Files that say something about the archive itself. */
const TRIVIA = /\.(txt|nfo|sfv|url|db|ini)$/i

/** Whether a RAR is a later part of a split one: "Book.part2.rar". Only the first is worth a try, to say why it fails. */
export const laterPart = (file: string) => /\.part0*(?:[2-9]|[1-9]\d+)\.rar$/i.test(file)

/**
 * Where an entry goes inside the folder, or null for one that is left out. Names come from whoever
 * made the archive, so each part is made safe and none can lead out of the folder.
 */
export function placeOf(name: string): string | null {
  const parts = name.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.')
  if (!parts.length || parts.some((p) => p === '..' || p === '__MACOSX' || p.startsWith('.'))) return null
  if (/^[a-z]:$/i.test(parts[0])) return null
  const safe = parts.map(safeSegment)
  return safe.every(Boolean) ? path.join(...safe) : null
}

function kindOf(file: string): 'zip' | 'other' {
  const head = Buffer.alloc(4)
  const fd = openSync(file, 'r')
  try {
    readSync(fd, head, 0, 4, 0)
  } finally {
    closeSync(fd)
  }
  return head[0] === 0x50 && head[1] === 0x4b ? 'zip' : 'other'
}

/**
 * Unpacks a zip, RAR or 7z into a folder. `room` is the most bytes it may take. It either unpacks
 * everything or fails; the caller clears the folder then. Heavy, so it belongs on a thread of its own.
 */
export async function unpackArchive(file: string, into: string, room: number): Promise<Unpacked> {
  const names = new Set<string>()
  let used = 0
  let pages = 0
  let others = 0
  /** Notes the entry and answers where to write it, or null to leave it out. */
  const place = (name: string, size: number) => {
    const wanted = placeOf(name)
    if (!wanted) return null
    const { dir, name: base, ext } = path.parse(wanted)
    let to = wanted
    // Two names that only differ in case are one file on many disks, so the second gets a number.
    for (let i = 2; names.has(to.toLowerCase()); i++) to = path.join(dir, `${base} (${i})${ext}`)
    names.add(to.toLowerCase())
    if (names.size > MOST_FILES) throw new Error('There are too many files in the archive')
    used += size
    if (used > room) throw new Error('There is too little room left on the disk to unpack the archive')
    const kept = keepEntry(name)
    if (kept?.kind === 'page') pages++
    else if (!kept && !TRIVIA.test(name)) others++
    const target = path.join(into, to)
    mkdirSync(path.dirname(target), { recursive: true })
    return target
  }
  if (kindOf(file) === 'zip') {
    const entries = listZip(file)
    if (!entries) throw new Error('The archive is damaged')
    for (const [name, entry] of entries) {
      if (/[\\/]$/.test(name)) continue
      const target = place(name, entry.size)
      if (target) await unzipEntry(file, entry, target)
    }
  } else {
    if (/\.part0*1\.rar$/i.test(file)) throw new Error("The archive is split over several files, which can't be unpacked here")
    if (statSync(file).size > MOST_IN_MEMORY) throw new Error('RAR and 7z archives over 1 GB have to be unpacked by hand')
    for await (const entry of archiveFiles(readFileSync(file), true)) {
      const target = place(entry.name, entry.size)
      if (target) writeFileSync(target, entry.read(), { flag: 'wx' })
    }
  }
  if (!names.size) throw new Error('The archive is empty')
  return { files: names.size, comic: pages >= LEAST_PAGES && !others }
}
