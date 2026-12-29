import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { offload } from '../jobs/offload.js'
import { hiddenName } from '../library/library-types.js'
import { formatOfFile } from '../library/media-types.js'
import { byName } from '../library/natural.js'
import { pathHash } from '../library/paths.js'
import { keepEntry } from './archive-entries.js'

/** Fewer pictures than this are a cover and its back, not a comic. */
const LEAST = 3
/** A folder changed more recently than this may still be being copied. */
const SETTLED_MS = 2 * 60_000

/** Folders under root that hold a comic as loose pictures and nothing else to read or play. */
async function pictureFolders(root: string, signal?: AbortSignal): Promise<{ dir: string; pages: string[]; info?: string }[]> {
  const out: { dir: string; pages: string[]; info?: string }[] = []
  const walk = async (dir: string, depth: number) => {
    if (depth > 8 || signal?.aborted) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const names = entries.filter((e) => e.isFile() && !hiddenName(e.name, false)).map((e) => e.name)
    const pages = names.filter((n) => keepEntry(n)?.kind === 'page')
    if (dir !== root && pages.length >= LEAST && !names.some((n) => formatOfFile(n) === 'comic' || formatOfFile(n) === 'audiobook' || /\.(pdf|epub)$/i.test(n))) {
      out.push({ dir, pages: pages.sort(byName), info: names.find((n) => keepEntry(n)?.kind === 'info') })
    }
    for (const e of entries) if (e.isDirectory() && !hiddenName(e.name, true)) await walk(path.join(dir, e.name), depth + 1)
  }
  await walk(root, 0)
  return out
}

/**
 * Makes a CBZ beside each folder of pictures in a library's folder, for the scan to find. The
 * pictures stay as they are. A folder already done is left, and so is one whose comic was taken
 * out of the library on purpose. Returns what went wrong, for the scan's report.
 */
export async function packPictureFolders(root: string, excluded: Set<string>, signal?: AbortSignal): Promise<string[]> {
  const problems: string[] = []
  for (const { dir, pages, info } of await pictureFolders(root, signal)) {
    if (signal?.aborted) break
    const target = `${dir}.cbz`
    if (existsSync(target) || excluded.has(pathHash(target))) continue
    try {
      if (Date.now() - (await stat(dir)).mtimeMs < SETTLED_MS) continue
      const xml = info ? await readFile(path.join(dir, info), 'utf8') : null
      await offload('comics/pack', 'packCbz', [target, xml, pages.map((p) => path.join(dir, p))])
    } catch (err) {
      problems.push(`${dir}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return problems
}
