import type { ReadingInsights } from '@biblionox/api-client'
import { ins } from '../lib/insightsText'
import { duration } from './format'
import { monthTitle } from './months'

const WIDTH = 1080
const HEIGHT = 1350
const EDGE = 80
const TOP = 330

/** Columns and size of covers so that all of them fit under the heading. */
export function coverGrid(count: number, width = WIDTH - EDGE * 2, height = HEIGHT - TOP - EDGE, gap = 20) {
  for (let columns = 1; ; columns++) {
    const w = Math.min(360, (width - gap * (columns - 1)) / columns)
    const h = w * 1.5
    if (Math.ceil(count / columns) * (h + gap) - gap <= height) return { columns, w, h, gap }
  }
}

const load = (src: string) =>
  new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image()
    // Without this a picture with covers in it could not be saved.
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })

/** Draws the month with the covers of its finished books, and hands it over as a file. */
export async function saveMonthPicture(month: string, data: ReadingInsights, fileUrl: (file: { url: string }) => string) {
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(ins('month.failed'))
  ctx.fillStyle = '#f6f1e7'
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  ctx.fillStyle = '#2b2620'
  ctx.font = '700 76px Georgia, serif'
  ctx.fillText(monthTitle(month), EDGE, 160, WIDTH - EDGE * 2)
  ctx.font = '40px Georgia, serif'
  ctx.fillText(ins('month.lead', { books: data.totals.finished, time: duration(data.totals.seconds) }), EDGE, 240, WIDTH - EDGE * 2)

  const books = data.finished.slice(0, 60)
  const { columns, w, h, gap } = coverGrid(books.length)
  const covers = await Promise.all(books.map((b) => load(fileUrl({ url: `/api/v2/works/${encodeURIComponent(b.workId)}/cover?w=480` }))))
  covers.forEach((img, i) => {
    const x = EDGE + (i % columns) * (w + gap)
    const y = TOP + Math.floor(i / columns) * (h + gap)
    ctx.fillStyle = '#d9cfbd'
    ctx.fillRect(x, y, w, h)
    if (!img) {
      ctx.fillStyle = '#2b2620'
      ctx.font = `${Math.max(12, w / 9)}px Georgia, serif`
      ctx.fillText(books[i].title, x + w * 0.08, y + h / 2, w * 0.84)
      return
    }
    // The whole cover, centred in its place.
    const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight)
    const [iw, ih] = [img.naturalWidth * scale, img.naturalHeight * scale]
    ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih)
  })

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error(ins('month.failed'))
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${month}.png`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
