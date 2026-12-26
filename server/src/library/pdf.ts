import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'

const assets = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
/** A folder of files that ship with pdf.js, with the closing slash it asks for. */
const asset = (name: string) => `${path.join(assets, name)}/`

/**
 * Opens a PDF for a quick look, reading only the parts that are asked for: a scanned book can be
 * hundreds of megabytes, and its details and first page are a small part of that. Heavy enough to
 * belong on the helper thread (see offload). Null when the file can't be opened as a PDF, which
 * includes one that needs a password.
 */
export async function withPdf<T>(file: string, use: (doc: PDFDocumentProxy) => Promise<T>): Promise<T | null> {
  // The build for Node; the default one expects a browser.
  const { getDocument, PDFDataRangeTransport } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch {
    return null
  }
  let open = true
  class FromDisk extends PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      // Later, not now: pdf.js notes that it is waiting for this part only after asking for it.
      queueMicrotask(() => {
        if (!open) return
        const part = new Uint8Array(end - begin)
        let got = 0
        try {
          got = readSync(fd, part, 0, part.length, begin)
        } catch {
          // An unreadable part is handed over empty and the document fails to open.
        }
        this.onDataRange(begin, got === part.length ? part : part.slice(0, got))
      })
    }
  }
  try {
    const task = getDocument({
      range: new FromDisk(fstatSync(fd).size, null),
      disableAutoFetch: true,
      disableStream: true,
      disableFontFace: true,
      useSystemFonts: false,
      standardFontDataUrl: asset('standard_fonts'),
      cMapUrl: asset('cmaps'),
      cMapPacked: true,
      wasmUrl: asset('wasm'),
      iccUrl: asset('iccs'),
      verbosity: 0
    })
    try {
      return await use(await task.promise)
    } finally {
      await task.destroy()
    }
  } catch {
    return null
  } finally {
    open = false
    closeSync(fd)
  }
}

/** As wide as the largest cover the apps ask for. */
const COVER_WIDTH = 960
/** A page as long as a poster roll is not a cover, and would take a great deal of memory to draw. */
const MAX_RATIO = 4

/** For offload(): the first page of a PDF as a JPEG, or null when it can't be drawn. */
export async function pdfFirstPageOf(file: string): Promise<{ data: Uint8Array; ext: string } | null> {
  // Drawing needs a native library that isn't built for every platform. Without it PDFs have no cover.
  const canvasLib = await import('@napi-rs/canvas').catch(() => null)
  if (!canvasLib) return null
  return withPdf(file, async (doc) => {
    const page = await doc.getPage(1)
    const natural = page.getViewport({ scale: 1 })
    if (!(natural.width > 0) || !(natural.height > 0) || natural.height / natural.width > MAX_RATIO) return null
    const viewport = page.getViewport({ scale: COVER_WIDTH / natural.width })
    const canvas = canvasLib.createCanvas(Math.round(viewport.width), Math.round(viewport.height))
    const drawing = page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport, background: '#ffffff' })
    await drawing.promise
    return { data: new Uint8Array(canvas.toBuffer('image/jpeg', 85)), ext: 'jpg' }
  })
}
