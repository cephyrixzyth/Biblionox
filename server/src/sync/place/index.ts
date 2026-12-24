import { cfiFromKoreader, koreaderFromCfi } from './epub.js'

/**
 * Turns a reading position from the form one reader saves into the form another opens, so that
 * moving between KOReader and the web or phone reader lands on the same line and not just near
 * the same percentage. EPUBs are matched by walking the chapter; PDFs and comics by page number.
 * Anything else gives null, and the caller falls back to the percentage.
 */

const EPUB = /\.(epub|kepub)$/i
const PAGED = /\.(pdf|cbz|cbr|cb7|cbt)$/i

/** The position the web and phone readers open, for one KOReader sent about this file. */
export async function placeFromKoreader(file: string, progress: string): Promise<string | null> {
  try {
    if (EPUB.test(file)) return await cfiFromKoreader(file, progress)
    if (PAGED.test(file) && /^\d{1,7}$/.test(progress) && Number(progress) >= 1) return `page:${Number(progress)}`
  } catch (err) {
    console.error('Could not match a KOReader position to the book:', err instanceof Error ? err.message : err)
  }
  return null
}

/** The position KOReader opens, for one the web or phone reader saved about this file. */
export async function placeForKoreader(file: string, locator: string | null | undefined): Promise<string | null> {
  if (!locator) return null
  try {
    if (EPUB.test(file) && locator.startsWith('epubcfi(')) return await koreaderFromCfi(file, locator)
    const page = /^page:(\d{1,7})$/.exec(locator)?.[1]
    if (PAGED.test(file) && page && Number(page) >= 1) return String(Number(page))
  } catch (err) {
    console.error('Could not match a saved position to the book for KOReader:', err instanceof Error ? err.message : err)
  }
  return null
}
