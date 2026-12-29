import { copyFile, mkdir, rename, rm, stat, statfs } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { converted } from '../convert/index.js'
import { offloadAlone } from '../jobs/offload.js'
import type { JobQueue } from '../jobs/queue.js'
import type { Unpacked } from '../library/unpack.js'
import { File, type NoctifluxRun } from '../model/index.js'
import { extOf } from './actions.js'
import type { NoctifluxSettings } from './config.js'
import { guarded, isZip, OWN_FILE_JOB, stagingFor, unpackFolder, type RunOptions } from './runs.js'
import { putAside, replaceInboxFile, replaceLibraryFile } from './swap.js'

/** Left free on the disk after unpacking, so the server itself can go on writing. */
const SPARE = 1024 * 1024 * 1024
/** Books pack to a tenth of their size at the very best; an archive that claims far more is a trap. */
const MOST_GROWTH = 100

/** Makes the new file in `dir` and says where it is, or null when there was nothing to gain. */
async function make(run: NoctifluxRun, s: NoctifluxSettings, dir: string, signal: AbortSignal): Promise<string | null> {
  const source = run.get('sourcePath') as string
  const base = path.basename(source, path.extname(source))
  switch (run.get('action')) {
    case 'ebook-epub': {
      const out = path.join(dir, `${base}.epub`)
      // The converted book is kept in the cache for downloads, so this works on a copy of it.
      await copyFile(await converted(source, 'epub'), out)
      return out
    }
    case 'comic-cbz': {
      const out = path.join(dir, `${base}.cbz`)
      await offloadAlone('comics/repack', 'repackComic', [source, out, true], signal)
      return out
    }
    case 'comic-shrink': {
      let cbz = source
      if (extOf(source) !== 'cbz') {
        cbz = path.join(dir, 'pages.cbz')
        await offloadAlone('comics/repack', 'repackComic', [source, cbz, true], signal)
      }
      const out = path.join(dir, `${base}.cbz`)
      const { changed } = await offloadAlone<{ changed: number }>('comics/shrink', 'shrinkCbz', [cbz, out, s.comicMaxHeight, s.comicQuality], signal)
      return changed ? out : null
    }
    default:
      throw new Error('This can only be done by Noctiflux')
  }
}

/** Unpacks an archive in the inbox into a folder beside it, or into a CBZ when it holds only the pages of a comic. */
async function unpack(run: NoctifluxRun, dir: string, signal: AbortSignal) {
  const source = run.get('sourcePath') as string
  const place = unpackFolder(source)
  // Built under a name scans skip, on the same disk, so the files show up all at once.
  const building = path.join(path.dirname(source), `.biblionox-unpacking-${run.get('id') as string}`)
  await rm(building, { recursive: true, force: true })
  await mkdir(building)
  try {
    const disk = await statfs(building)
    const room = Math.min(Math.max(0, disk.bavail * disk.bsize - SPARE), (await stat(source)).size * MOST_GROWTH + SPARE)
    const { files, comic } = await offloadAlone<Unpacked>('library/unpack', 'unpackArchive', [source, building, room], signal)
    if (comic) {
      const cbz = path.join(dir, `${path.basename(place)}.cbz`)
      await offloadAlone('comics/repack', 'repackComic', [source, cbz, true], signal)
      return { ...(await replaceInboxFile(source, cbz)), summary: null }
    }
    let target = place
    for (let i = 2; existsSync(target); i++) target = `${place} (${i})`
    await rename(building, target)
    // The archive is set aside so the next scan doesn't unpack it again.
    return { path: target, size: null, originalsDir: await putAside(source), summary: `Unpacked ${files} files` }
  } finally {
    await rm(building, { recursive: true, force: true })
  }
}

/** "files.work": converts, shrinks or unpacks a file here, and puts the result in its place. */
export function defineOwnFileJob(queue: JobQueue, options: RunOptions = {}) {
  queue.define<{ runId: string }, Record<string, unknown>>(OWN_FILE_JOB, {
    // The same file gives the same answer; a failure is shown rather than tried again.
    maxAttempts: 1,
    stages: [
      guarded<{ runId: string }, Record<string, unknown>>('work', async (ctx, run, s) => {
        const source = run.get('sourcePath') as string
        const fileId = run.get('fileId') as string | null
        const dir = stagingFor(s, run.get('id') as string)
        await rm(dir, { recursive: true, force: true })
        await mkdir(dir, { recursive: true })
        await run.update({ status: 'waiting' })
        let done: Record<string, unknown>
        if (run.get('action') === 'unpack') {
          const got = await unpack(run, dir, ctx.signal)
          done = { resultPath: got.path, originalsDir: got.originalsDir, finalSize: got.size, summary: got.summary }
        } else {
          const result = await make(run, s, dir, ctx.signal)
          if (ctx.signal.aborted) return
          if (!result) {
            done = { summary: 'The pages are as small as they get; nothing was changed' }
          } else {
            if (!(await isZip(result))) throw new Error('The new file came out wrong; the book was left as it was')
            const file = fileId ? await File.findByPk(fileId) : null
            if (fileId && !file) throw new Error('The book file was removed while it was being worked on')
            const placed = file ? await replaceLibraryFile(file, result, s.keepOriginals) : await replaceInboxFile(source, result)
            done = { resultPath: placed.path, originalsDir: placed.originalsDir, finalSize: placed.size }
          }
        }
        await run.update({ ...done, status: 'done', progress: 1, finishedAt: new Date() })
        await rm(dir, { recursive: true, force: true })
        // The file is in place; a follow-up that can't be queued doesn't undo that.
        await (fileId ? options.onFileChanged?.() : options.onInboxChanged?.())?.catch(() => undefined)
      })
    ]
  })
}
