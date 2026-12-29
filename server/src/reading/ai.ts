import Anthropic from '@anthropic-ai/sdk'

/**
 * The AI service that writes recaps and book guides. Nothing is sent anywhere unless the server
 * owner sets one up, because the text of books goes to it:
 *
 * - AI_URL: the base address (ending in /v1) of a service with an OpenAI-style "chat/completions"
 *   endpoint, which Ollama, LM Studio, llama.cpp, vLLM and most hosted services offer. AI_MODEL
 *   names the model; AI_API_KEY is sent if the service needs one.
 * - AI_API=anthropic: Claude through Anthropic's own API, with AI_API_KEY and optionally AI_MODEL.
 *
 * AI_PART_CHARS is how much of a book is sent per request (8000 characters, about 2000 tokens,
 * unless set), and AI_TIMEOUT_SECONDS how long one answer may take (300).
 */
export interface AiConfig {
  api: 'openai' | 'anthropic'
  url?: string
  apiKey?: string
  model: string
  partChars: number
  timeoutMs: number
}

const DEFAULT_CLAUDE = 'claude-opus-5-6'

export function aiConfig(env = process.env): AiConfig | null {
  const url = env.AI_URL?.trim().replace(/\/+$/, '') || undefined
  const api = env.AI_API?.trim().toLowerCase() === 'anthropic' ? 'anthropic' : 'openai'
  const model = env.AI_MODEL?.trim()
  if (api === 'openai' && (!url || !model)) return null
  const partChars = Number(env.AI_PART_CHARS)
  const timeout = Number(env.AI_TIMEOUT_SECONDS)
  return {
    api,
    url,
    apiKey: env.AI_API_KEY?.trim() || undefined,
    model: model || DEFAULT_CLAUDE,
    partChars: Number.isFinite(partChars) && partChars >= 1000 ? Math.min(200_000, Math.round(partChars)) : 8000,
    timeoutMs: (Number.isFinite(timeout) && timeout > 0 ? timeout : 300) * 1000
  }
}

/** A question for the service. A picture needs a model that can see. */
export interface Question {
  system: string
  user: string
  image?: { type: 'image/jpeg' | 'image/png' | 'image/webp'; data: string }
}

export type Complete = (input: Question, signal?: AbortSignal) => Promise<string>

async function openAiStyle(c: AiConfig, input: Question, signal?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(c.timeoutMs)
  const res = await fetch(`${c.url}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}) },
    // No temperature or length limit: services differ in which of those they accept.
    body: JSON.stringify({
      model: c.model,
      stream: false,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.image ? [{ type: 'text', text: input.user }, { type: 'image_url', image_url: { url: `data:${input.image.type};base64,${input.image.data}` } }] : input.user }
      ]
    }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  })
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)
    throw new Error(`The AI service answered ${res.status}${detail ? `: ${detail}` : ''}`)
  }
  const body = (await res.json()) as { choices?: { message?: { content?: unknown } }[] }
  const content = body.choices?.[0]?.message?.content
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p: { text?: unknown }) => (typeof p?.text === 'string' ? p.text : '')).join('') : ''
  if (!text.trim()) throw new Error('The AI service sent an empty answer')
  return text
}

async function claude(c: AiConfig, input: Question, signal?: AbortSignal): Promise<string> {
  const client = new Anthropic({ ...(c.apiKey ? { apiKey: c.apiKey } : {}), ...(c.url ? { baseURL: c.url.replace(/\/v1$/, '') } : {}) })
  try {
    const message = await client.messages.create(
      { model: c.model, max_tokens: 16000, system: input.system, messages: [{ role: 'user', content: input.image ? [{ type: 'image', source: { type: 'base64', media_type: input.image.type, data: input.image.data } }, { type: 'text', text: input.user }] : input.user }] },
      { signal, timeout: c.timeoutMs }
    )
    if (message.stop_reason === 'refusal') throw new Error('The AI service declined to describe this part of the book')
    if (message.stop_reason === 'max_tokens') throw new Error('The AI service ran out of room before finishing its answer')
    const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
    if (!text.trim()) throw new Error('The AI service sent an empty answer')
    return text
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error('The AI service did not accept the key in AI_API_KEY', { cause: err })
    if (err instanceof Anthropic.NotFoundError) throw new Error(`The AI service does not know the model "${c.model}"`, { cause: err })
    if (err instanceof Anthropic.RateLimitError) throw new Error('The AI service is busy; it will be tried again', { cause: err })
    if (err instanceof Anthropic.APIError && err.status) throw new Error(`The AI service answered ${err.status}: ${err.message.slice(0, 200)}`, { cause: err })
    throw err
  }
}

/** Asks the configured service one question and gives back its answer as text. */
export const completer =
  (c: AiConfig): Complete =>
  (input, signal) =>
    c.api === 'anthropic' ? claude(c, input, signal) : openAiStyle(c, input, signal)
