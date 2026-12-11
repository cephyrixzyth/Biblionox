/**
 * Translation through a LibreTranslate-compatible server (self-hostable). Set TRANSLATE_URL and,
 * if the server needs one, TRANSLATE_API_KEY. Nothing is sent anywhere unless it is set.
 */
export interface TranslateConfig {
  url: string
  apiKey?: string
}

export function translateConfig(env = process.env): TranslateConfig | null {
  const url = env.TRANSLATE_URL?.trim()
  return url ? { url: url.replace(/\/+$/, ''), apiKey: env.TRANSLATE_API_KEY || undefined } : null
}

export async function translate(c: TranslateConfig, input: { text: string; target: string; source?: string }): Promise<{ text: string; detected: string | null }> {
  const res = await fetch(`${c.url}/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: input.text, source: input.source || 'auto', target: input.target, format: 'text', ...(c.apiKey ? { api_key: c.apiKey } : {}) }),
    signal: AbortSignal.timeout(30_000)
  })
  const body = (await res.json().catch(() => ({}))) as { translatedText?: string; detectedLanguage?: { language?: string }; error?: string }
  if (!res.ok || typeof body.translatedText !== 'string') throw new Error(body.error ?? `The translation server answered ${res.status}`)
  return { text: body.translatedText, detected: body.detectedLanguage?.language ?? null }
}

export async function translateLanguages(c: TranslateConfig): Promise<{ code: string; name: string }[]> {
  try {
    const res = await fetch(`${c.url}/languages`, { signal: AbortSignal.timeout(5000) })
    if (!res.ok) return []
    const list = (await res.json()) as { code?: string; name?: string }[]
    return list.filter((l) => l.code && l.name).map((l) => ({ code: l.code!, name: l.name! }))
  } catch {
    return []
  }
}
