import { readFileSync, writeFileSync } from 'node:fs'
import { unzipSync, zipSync, type Zippable } from 'fflate'

/** A page this many times taller than wide is a strip read by scrolling; its height says nothing about its detail. */
const STRIP = 3
/** The format can't hold a picture longer than this on either side. */
const WEBP_MOST = 16_383
/** A page has to come out at least this much smaller to be worth another round of compression. */
const WORTH = 0.95

/** Whether a JPEG is stored turned and says so. Drawing it would lose the note and leave it on its side. */
function turnedJpeg(b: Uint8Array): boolean {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  for (let at = 2; at + 4 < b.length && b[at] === 0xff && b[at + 1] !== 0xda; at += 2 + v.getUint16(at + 2)) {
    if (b[at + 1] !== 0xe1 || String.fromCharCode(...b.subarray(at + 4, at + 8)) !== 'Exif') continue
    const tiff = at + 10
    if (tiff + 8 > b.length) return false
    const little = b[tiff] === 0x49
    const dir = tiff + v.getUint32(tiff + 4, little)
    if (dir + 2 > b.length) return false
    for (let i = 0, n = v.getUint16(dir, little); i < n && dir + 14 + i * 12 <= b.length; i++) {
      const tag = dir + 2 + i * 12
      if (v.getUint16(tag, little) === 0x0112) return v.getUint16(tag + 8, little) > 1
    }
    return false
  }
  return false
}

const animatedWebp = (b: Uint8Array) => b.length > 20 && String.fromCharCode(...b.subarray(12, 16)) === 'VP8X' && (b[20] & 2) !== 0

/** Whether a page can be drawn again without losing something: movement, or which way up it is. */
const redrawable = (name: string, b: Uint8Array) => (/\.jpe?g$/i.test(name) ? !turnedJpeg(b) : /\.webp$/i.test(name) ? !animatedWebp(b) : /\.(png|bmp|avif)$/i.test(name))

/**
 * Writes a copy of a CBZ with its pages as WebP, no taller than `maxHeight` (0 keeps their size).
 * A page that wouldn't get smaller, or can't be drawn, stays exactly as it was. Heavy, so it
 * belongs on a thread of its own. `changed` is how many pages were made again; at 0 nothing is written.
 */
export async function shrinkCbz(source: string, target: string, maxHeight: number, quality: number): Promise<{ pages: number; changed: number }> {
  const canvasLib = await import('@napi-rs/canvas').catch(() => null)
  if (!canvasLib) throw new Error("This server can't draw pictures, so pages can't be shrunk")
  const zip = readFileSync(source)
  const names: string[] = []
  unzipSync(zip, { filter: (f) => (names.push(f.name), false) })
  const taken = new Set(names)
  const out: Zippable = {}
  let pages = 0
  let changed = 0
  for (const name of names) {
    if (name.endsWith('/')) continue
    // One page at a time: unpacked together, a long comic would fill the memory.
    const data = unzipSync(zip, { filter: (f) => f.name === name })[name]
    if (!data) continue
    const page = /\.(jpe?g|png|webp|avif|bmp|gif|jxl)$/i.test(name)
    if (page) pages++
    const renamed = name.replace(/\.[^.]+$/, '.webp')
    if (page && (renamed === name || !taken.has(renamed)) && redrawable(name, data)) {
      const smaller = await redraw(canvasLib, data, maxHeight, quality).catch(() => null)
      if (smaller && smaller.length < data.length * WORTH) {
        taken.add(renamed)
        out[renamed] = [smaller, { level: 0 }]
        changed++
        continue
      }
    }
    out[name] = [data, { level: page ? 0 : 6 }]
  }
  if (!pages) throw new Error('The archive has no page images')
  if (changed) writeFileSync(target, zipSync(out))
  return { pages, changed }
}

async function redraw(lib: typeof import('@napi-rs/canvas'), data: Uint8Array, maxHeight: number, quality: number): Promise<Uint8Array | null> {
  const image = await lib.loadImage(Buffer.from(data))
  const strip = image.height > image.width * STRIP
  const scale = maxHeight && !strip ? Math.min(1, maxHeight / image.height) : 1
  const width = Math.max(1, Math.round(image.width * scale))
  const height = Math.max(1, Math.round(image.height * scale))
  if (width > WEBP_MOST || height > WEBP_MOST) return null
  const canvas = lib.createCanvas(width, height)
  const pen = canvas.getContext('2d')
  pen.imageSmoothingEnabled = true
  pen.imageSmoothingQuality = 'high'
  pen.drawImage(image, 0, 0, width, height)
  return new Uint8Array(await canvas.encode('webp', quality))
}
