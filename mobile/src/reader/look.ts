import { cleanTaps, TAP_LAYOUTS, type TapMap } from '@biblionox/api-client'
import { kv } from '../storage'
import type { Palette } from '../theme'
import type { Chinese } from '../../../web/src/readers/chinese'
import type { PageFont, ReaderLook } from './protocol'

const KEY = 'reader.look'

export interface LookSettings {
  fontSize: number
  flow: 'paginated' | 'scrolled'
  font: PageFont
  chinese: Chinese
  rtl: boolean
  panels: boolean
  taps: TapMap
}

export function loadLook(): LookSettings {
  const saved = kv.get<Partial<LookSettings>>(KEY, {})
  return { fontSize: 100, flow: 'paginated', font: 'publisher', chinese: 'book', rtl: false, panels: false, ...saved, taps: cleanTaps(saved.taps) ?? [...TAP_LAYOUTS.sides] }
}
export const saveLook = (l: LookSettings) => kv.set(KEY, l)

export function readerLook(settings: LookSettings, p: Palette): ReaderLook {
  return { bg: p.bg, text: p.text, accent: p.accent, ...settings }
}

/** Splits base64 text into pieces small enough to pass into the WebView one at a time. */
export function chunk(text: string, size = 1 << 20): string[] {
  const out: string[] = []
  // Keep piece boundaries on multiples of 4 so each piece decodes on its own.
  const step = size - (size % 4)
  for (let i = 0; i < text.length; i += step) out.push(text.slice(i, i + step))
  return out
}
