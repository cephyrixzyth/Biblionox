/**
 * A speech server with an OpenAI-style "audio/speech" endpoint, which most self-hosted voice
 * servers offer. Set TTS_URL to its base (ending in /v1), and optionally TTS_API_KEY, TTS_MODEL,
 * TTS_VOICES (comma-separated) and TTS_FORMAT (mp3, the default, or wav, opus, flac, aac).
 */
export interface SpeechConfig {
  url: string
  apiKey?: string
  model: string
  voices: string[]
  format: string
}

export const SPEECH_MIME: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', opus: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac' }

export function speechConfig(env = process.env): SpeechConfig | null {
  const url = env.TTS_URL?.trim()
  if (!url) return null
  const format = (env.TTS_FORMAT ?? 'mp3').toLowerCase()
  return {
    url: url.replace(/\/+$/, ''),
    apiKey: env.TTS_API_KEY || undefined,
    model: env.TTS_MODEL || 'tts-1',
    voices: (env.TTS_VOICES ?? 'alloy')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
    format: SPEECH_MIME[format] ? format : 'mp3'
  }
}

const headers = (c: SpeechConfig) => ({ 'Content-Type': 'application/json', ...(c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}) })

/** Voices the server lists, if it has a list endpoint; otherwise the configured ones. */
export async function speechVoices(c: SpeechConfig): Promise<string[]> {
  try {
    const res = await fetch(`${c.url}/audio/voices`, { headers: headers(c), signal: AbortSignal.timeout(5000) })
    if (res.ok) {
      const body = (await res.json()) as { voices?: (string | { id?: string; name?: string })[] }
      const list = (body.voices ?? []).map((v) => (typeof v === 'string' ? v : (v.id ?? v.name ?? ''))).filter(Boolean)
      if (list.length) return list
    }
  } catch {
    // No list endpoint: use the configured voices.
  }
  return c.voices
}

/** Speaks one piece of text; returns the audio in the configured format. */
export async function synthesize(c: SpeechConfig, input: { text: string; voice?: string; speed?: number }, signal?: AbortSignal): Promise<Buffer> {
  const res = await fetch(`${c.url}/audio/speech`, {
    method: 'POST',
    headers: headers(c),
    body: JSON.stringify({
      model: c.model,
      input: input.text,
      voice: input.voice || c.voices[0],
      speed: Math.min(4, Math.max(0.25, input.speed ?? 1)),
      response_format: c.format
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000)
  })
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200)
    throw new Error(`The speech server answered ${res.status}${detail ? `: ${detail}` : ''}`)
  }
  const audio = Buffer.from(await res.arrayBuffer())
  if (!audio.length) throw new Error('The speech server sent no audio')
  return audio
}
