import { readFileSync, statSync } from 'node:fs'
import type { Section } from './text.js'

/** A PDF larger than this is left alone; the whole file is held in memory while it is read. */
const MAX_BYTES = 100 * 1024 * 1024
const MAX_PAGES = 5000
/** Reading stops once this much text has been taken. */
const MAX_CHARS = 8 * 1024 * 1024

/**
 * The text a PDF carries, one section per page ("page:3"), in page order. A scanned PDF has none
 * and comes back empty; text recognition can give it some. Unpacks the whole file, so it is run
 * on the helper thread (see offload).
 */
export async function pdfSectionsOf(file: string): Promise<Section[]> {
  if (statSync(file).size > MAX_BYTES) throw new Error('The PDF is larger than 100 MB')
  // The build for Node; the default one expects a browser.
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(readFileSync(file)), disableFontFace: true, useSystemFonts: false, verbosity: 0 })
  try {
    const doc = await task.promise
    const out: Section[] = []
    let chars = 0
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES) && chars < MAX_CHARS; n++) {
      const page = await doc.getPage(n)
      const content = await page.getTextContent()
      const text = content.items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('')
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join('\n')
      page.cleanup()
      if (!text) continue
      chars += text.length
      out.push({ href: `page:${n}`, chapter: null, text })
    }
    return out
  } finally {
    await task.destroy()
  }
}
