/** A highlight drawn as a picture, in the browser. Nothing here is sent anywhere. */

export const DESIGNS = ['paper', 'ink', 'bold', 'quiet'] as const
export type Design = (typeof DESIGNS)[number]

/** Colours of the picture itself: it looks the same wherever it is sent. */
const LOOKS: Record<Design, { bg: string; text: string; soft: string; mark: string; family: string }> = {
  paper: { bg: '#f7f1e3', text: '#2a241d', soft: '#5f5446', mark: '#b7791f', family: 'Georgia, "Times New Roman", serif' },
  ink: { bg: '#14151a', text: '#eceae4', soft: '#b4b1a8', mark: '#d8a84e', family: 'Georgia, "Times New Roman", serif' },
  bold: { bg: '#7a2e3a', text: '#fff6ee', soft: '#f0d5d0', mark: '#f2b880', family: 'system-ui, "Segoe UI", sans-serif' },
  quiet: { bg: '#ffffff', text: '#1d1f23', soft: '#575b63', mark: '#2f6f62', family: 'system-ui, "Segoe UI", sans-serif' }
}

export const WIDTH = 1080
export const HEIGHT = 1350
const EDGE = 96
const COVER_HEIGHT = 240
const QUOTE_TOP = 190
const QUOTE_HEIGHT = HEIGHT - QUOTE_TOP - EDGE - COVER_HEIGHT - 60
const SIZES = [72, 64, 56, 50, 44, 40, 36, 32]
const LEADING = 1.42

type Measure = (text: string, size: number) => number

/** Words, and single characters where a "word" is wider than the line (or the script has no spaces). */
function pieces(text: string, size: number, width: number, measure: Measure) {
  const out: { text: string; space: boolean }[] = []
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (measure(word, size) <= width) out.push({ text: word, space: true })
    else Array.from(word).forEach((ch, i) => out.push({ text: ch, space: i === 0 }))
  }
  return out
}

function wrap(text: string, size: number, width: number, measure: Measure): string[] {
  const lines: string[] = []
  let line = ''
  for (const p of pieces(text, size, width, measure)) {
    const next = line ? `${line}${p.space ? ' ' : ''}${p.text}` : p.text
    if (line && measure(next, size) > width) {
      lines.push(line)
      line = p.text
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}

/** The largest size the quote fits at; past the smallest, it is cut at a word and ends with "…". */
export function fitQuote(text: string, width: number, height: number, measure: Measure): { size: number; lines: string[]; cut: boolean } {
  for (const size of SIZES) {
    const lines = wrap(text, size, width, measure)
    if (lines.length * size * LEADING <= height) return { size, lines, cut: false }
  }
  const size = SIZES[SIZES.length - 1]
  const lines = wrap(text, size, width, measure).slice(0, Math.floor(height / (size * LEADING)))
  let last = lines[lines.length - 1] ?? ''
  while (last && measure(`${last}…`, size) > width) {
    const space = last.lastIndexOf(' ')
    last = space > 0 ? last.slice(0, space) : Array.from(last).slice(0, -1).join('')
  }
  lines[lines.length - 1] = `${last.replace(/[\s,;:–—-]+$/, '')}…`
  return { size, lines, cut: true }
}

export interface Quote {
  text: string
  title: string
  author?: string | null
}

/** One line, shortened to fit. */
function clip(ctx: CanvasRenderingContext2D, text: string, width: number) {
  if (ctx.measureText(text).width <= width) return text
  const chars = Array.from(text)
  while (chars.length && ctx.measureText(`${chars.join('')}…`).width > width) chars.pop()
  return `${chars.join('').trimEnd()}…`
}

export function drawQuote(canvas: HTMLCanvasElement, quote: Quote, design: Design, cover: HTMLImageElement | null): boolean {
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) return false
  const look = LOOKS[design]
  const width = WIDTH - EDGE * 2
  ctx.fillStyle = look.bg
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'

  ctx.fillStyle = look.mark
  ctx.fillRect(EDGE, 110, 120, 10)

  const fitted = fitQuote(quote.text, width, QUOTE_HEIGHT, (t, size) => {
    ctx.font = `${size}px ${look.family}`
    return ctx.measureText(t).width
  })
  ctx.font = `${fitted.size}px ${look.family}`
  ctx.fillStyle = look.text
  fitted.lines.forEach((line, i) => ctx.fillText(line, EDGE, QUOTE_TOP + fitted.size + i * fitted.size * LEADING))

  const bottom = HEIGHT - EDGE
  let x = EDGE
  if (cover && cover.naturalWidth) {
    const w = Math.min(COVER_HEIGHT, (cover.naturalWidth / cover.naturalHeight) * COVER_HEIGHT)
    ctx.drawImage(cover, x, bottom - COVER_HEIGHT, w, COVER_HEIGHT)
    x += w + 40
  }
  const room = WIDTH - EDGE - x
  ctx.fillStyle = look.text
  ctx.font = `600 36px ${look.family}`
  ctx.fillText(clip(ctx, quote.title, room), x, bottom - (quote.author ? 62 : 16))
  if (quote.author) {
    ctx.fillStyle = look.soft
    ctx.font = `30px ${look.family}`
    ctx.fillText(clip(ctx, quote.author, room), x, bottom - 16)
  }
  return true
}
