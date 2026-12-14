import { readFile, stat } from 'node:fs/promises'
import { ingestLocalReferenceFeed } from './references.js'

export function scheduleReferenceFeeds(config = process.env.REFERENCE_FEEDS_FILE) {
  if (!config) return async () => undefined
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = async () => {
    try {
      if ((await stat(config)).size > 64_000) throw new Error('Reference feed configuration exceeds 64 KB')
      const feeds: unknown = JSON.parse(await readFile(config, 'utf8'))
      if (!Array.isArray(feeds) || feeds.length > 25) throw new Error('Expected a list of up to 25 reference feeds')
      for (const [index, entry] of feeds.entries()) {
        if (stopped) return
        if (typeof entry?.libraryId !== 'string' || typeof entry?.file !== 'string') {
          console.warn(`Reference feed ${index + 1} needs a libraryId and file`)
          continue
        }
        try {
          const { added, conflicts, failed } = await ingestLocalReferenceFeed(entry.libraryId, entry.file)
          if (added || conflicts || failed) console.info(`Reference feed ${index + 1}: ${added} added, ${conflicts} conflicts, ${failed} failed`)
        } catch {
          console.warn(`Reference feed ${index + 1} could not be imported`)
        }
      }
    } catch {
      console.warn('Unable to read the reference feed configuration')
    } finally {
      if (!stopped) {
        timer = setTimeout(() => { inFlight = check() }, 60 * 60_000)
        timer.unref()
      }
    }
  }
  let inFlight = check()
  return async () => {
    stopped = true
    clearTimeout(timer)
    await inFlight
  }
}
