import { readableAccent, type Theme } from '@biblionox/ui'
import { useEffect, useState, type CSSProperties } from 'react'
import { useAppearance } from '../appearance/store'
import { useApp } from '../context'
import { useReaderPrefs } from './prefs'

const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0')

/**
 * The colour a picture is remembered by: of its pixels sorted into twelve hues, the hue with the
 * most colour in it. Null for a picture that is all but grey.
 */
export function strongest(pixels: Uint8ClampedArray): string | null {
  const bins = Array.from({ length: 12 }, () => ({ weight: 0, r: 0, g: 0, b: 0 }))
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b, a] = [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
    const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)]
    const spread = hi - lo
    // Too grey, or see-through, to count.
    if (a < 128 || spread < 40) continue
    const sixth = hi === r ? ((g - b) / spread + 6) % 6 : hi === g ? (b - r) / spread + 2 : (r - g) / spread + 4
    const bin = bins[Math.floor(sixth * 2) % 12]
    const weight = spread / 255
    bin.weight += weight
    bin.r += r * weight
    bin.g += g * weight
    bin.b += b * weight
  }
  const best = bins.reduce((x, y) => (y.weight > x.weight ? y : x))
  if (best.weight < pixels.length / 4 / 100) return null
  return `#${hex(best.r / best.weight)}${hex(best.g / best.weight)}${hex(best.b / best.weight)}`
}

const SIZE = 48
const known = new Map<string, string | null>()

async function colourOf(url: string): Promise<string | null> {
  if (known.has(url)) return known.get(url)!
  const img = new Image()
  img.src = url
  await img.decode()
  const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE })
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, SIZE, SIZE)
  const found = strongest(ctx.getImageData(0, 0, SIZE, SIZE).data)
  known.set(url, found)
  return found
}

/** The accent for a page about one book, from its cover, if the person asked for that. */
export function useCoverColour(work: { id: string; coverUrl?: string } | null | undefined): CSSProperties | undefined {
  const { client } = useApp()
  const base = work && (work.coverUrl ?? `/api/v2/works/${encodeURIComponent(work.id)}/cover`)
  const url = base ? client.fileUrl({ url: `${base}${base.includes('?') ? '&' : '?'}w=240` }) : null
  const { eink } = useReaderPrefs()
  // E-ink mode is black on white throughout.
  const on = useAppearance().accentFrom === 'cover' && !eink
  const [colour, setColour] = useState<string | null>(null)
  useEffect(() => {
    setColour(null)
    if (!on || !url) return
    let live = true
    // A book without a cover, or one that can't be read, keeps the theme's colour.
    colourOf(url).then((c) => live && setColour(c), () => undefined)
    return () => {
      live = false
    }
  }, [on, url])
  if (!on || !colour) return undefined
  const { accent, ink } = readableAccent(colour, (document.documentElement.dataset.theme ?? 'light') as Theme)
  // styles.css mixes the last two from the accent on the whole page, so they are mixed again here.
  const part = (n: number) => `color-mix(in srgb, ${accent} ${n}%, transparent)`
  return { ['--accent' as string]: accent, ['--accent-text' as string]: ink, ['--accent-soft' as string]: part(14), ['--accent-line' as string]: part(42) }
}
