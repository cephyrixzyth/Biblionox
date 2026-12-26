import { applyPronunciations, speakable, type PronunciationRule } from '@biblionox/api-client'
import * as Speech from 'expo-speech'
import { kv } from '../storage'

/**
 * Read aloud with the phone's own voices. The reader page picks the sentences and highlights
 * them; this side speaks one at a time and tells the page when it is done.
 */
const KEY = 'reader.speech'

export interface SpeechSettings {
  /** The phone's voice id, or null for its default voice in the book's language. */
  voice: string | null
  rate: number
}

export const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2]
export const loadSpeech = (): SpeechSettings => ({ voice: null, rate: 1, ...kv.get<Partial<SpeechSettings>>(KEY, {}) })
export const saveSpeech = (s: SpeechSettings) => kv.set(KEY, s)

/** Android refuses text over its limit (about 4000 characters), so a very long sentence goes in parts. */
export function speechParts(text: string, max = 3000): string[] {
  const out: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    const space = rest.lastIndexOf(' ', max)
    const cut = space > 0 ? space : max
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out
}

export interface PhoneSpeaker {
  say(id: number, text: string, lang: string | null): void
  hush(): void
}

/** Speaks what the page asks for. `said` runs once per sentence, unless it was hushed first. */
export function phoneSpeaker(settings: () => SpeechSettings, said: (id: number, error?: string) => void, rules: () => PronunciationRule[] = () => []): PhoneSpeaker {
  // Callbacks of a sentence that was hushed can still arrive; only the current one counts.
  let run = 0
  return {
    say(id, text, lang) {
      const mine = ++run
      const words = speakable(applyPronunciations(text, rules()), lang)
      // All markers or ornaments: on to the next sentence.
      if (!words) return said(id)
      const parts = speechParts(words)
      const next = (i: number) => {
        if (mine !== run) return
        if (i >= parts.length) return said(id)
        const { voice, rate } = settings()
        Speech.speak(parts[i], {
          rate,
          ...(voice ? { voice } : lang ? { language: lang } : {}),
          onDone: () => next(i + 1),
          onError: (e) => {
            if (mine === run) said(id, e?.message || 'speech')
          }
        })
      }
      next(0)
    },
    hush() {
      run++
      void Speech.stop()
    }
  }
}

/** The phone's voices for a language (all of them when none match), best quality first. */
export async function voicesFor(lang: string | null): Promise<Speech.Voice[]> {
  const all = await Speech.getAvailableVoicesAsync()
  const base = lang?.toLowerCase().split(/[-_]/)[0]
  const match = base ? all.filter((v) => v.language.toLowerCase().split(/[-_]/)[0] === base) : []
  return (match.length ? match : all).slice().sort((a, b) => Number(b.quality === 'Enhanced') - Number(a.quality === 'Enhanced') || a.language.localeCompare(b.language) || a.name.localeCompare(b.name))
}
