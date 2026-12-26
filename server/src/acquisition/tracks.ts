import path from 'node:path'
import { normalise } from './release.js'

export type Tags = Record<string, string>

const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii']
const DISC = new RegExp(`(?:^|[^a-z])(?:cd|disc|disk|part)[\\s._-]*(\\d{1,3}|${[...WORDS, ...ROMAN].join('|')})(?![a-z0-9])`, 'i')

/** The disc a file's folders name ("CD 2", "Disc Two", "Part IX"), looking only inside the download. */
function folderDisc(root: string, file: string): number | undefined {
  const folders = path.relative(root, path.dirname(file)).split(path.sep).reverse()
  for (const folder of folders) {
    const found = DISC.exec(folder)?.[1].toLowerCase()
    if (found) return Number(found) || WORDS.indexOf(found) + 1 || ROMAN.indexOf(found) + 1
  }
  return undefined
}

/** "3", "3/12" and " 03 " are all 3. */
const tagNumber = (v: string | undefined) => {
  const n = parseInt(v ?? '', 10)
  return n > 0 ? n : undefined
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/**
 * The order to play a book's files in: by disc and track tags when every file has a place of its
 * own, else by disc folder and then by name, counting numbers as numbers.
 */
export function orderTracks(root: string, files: string[], tags: Map<string, Tags>): string[] {
  const placed = files.map((file) => {
    const t = tags.get(file) ?? {}
    const folder = folderDisc(root, file)
    return { file, folder: folder ?? 0, disc: tagNumber(t.disc) ?? folder ?? 1, track: tagNumber(t.track) }
  })
  const complete = placed.every((p) => p.track) && new Set(placed.map((p) => `${p.disc}/${p.track}`)).size === placed.length
  return placed.sort(complete ? (a, b) => a.disc - b.disc || a.track! - b.track! : (a, b) => a.folder - b.folder || byName(a.file, b.file)).map((p) => p.file)
}

/** Names to file the tracks under: their own, numbered in front when that would lose the order. */
export function trackFileNames(files: string[]): string[] {
  const names = files.map((f) => path.basename(f))
  const sorted = [...names].sort(byName)
  const keeps = new Set(names.map((n) => n.toLowerCase())).size === names.length && sorted.every((n, i) => n === names[i])
  const width = String(files.length).length
  return keeps ? names : names.map((n, i) => `${String(i + 1).padStart(width, '0')} - ${n}`)
}

/** A title without its leading number, or nothing when only a number or the book's name is left. */
function informative(raw: string, book: string) {
  const title = raw.replace(/_+/g, ' ').replace(/^\s*[([]?\d+[\])]?(?:\s*[-–.:]\s*|\s+)/, '').trim()
  const rest = ` ${normalise(title)} `.replace(` ${normalise(book)} `, ' ').replace(/\b(audio ?track|track|part|cd|disc|disk|file)\b|\d+/g, ' ')
  return rest.trim() ? title : null
}

/** Each chapter's name, from the track's title tag or file name; "Chapter N" when neither says. */
export function chapterNames(files: string[], tags: Map<string, Tags>, book: string): string[] {
  const usable = (names: (string | null)[]) => {
    const count = new Map<string, number>()
    for (const n of names) if (n) count.set(normalise(n), (count.get(normalise(n)) ?? 0) + 1)
    // The same title on several files is the book's or the disc's, not a chapter's.
    return names.map((n) => (n && count.get(normalise(n)) === 1 ? n : null))
  }
  const titled = usable(files.map((f) => informative(tags.get(f)?.title ?? '', book)))
  const named = usable(files.map((f) => informative(path.parse(f).name, book)))
  return files.map((_, i) => titled[i] ?? named[i] ?? `Chapter ${i + 1}`)
}

/** Who reads it, from the tags audiobooks usually keep that in. */
export function narratorOf(tags: Tags[]): string | undefined {
  for (const t of tags) {
    const name = (t.narrator ?? t.narratedby ?? t.composer)?.trim()
    if (name) return name
  }
  return undefined
}
