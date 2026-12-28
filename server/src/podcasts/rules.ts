/** Which new episodes of a show to take. Those turned away are kept in the list as ignored. */
export interface EpisodeRules {
  /** The title must have one of these in it. */
  include?: string[]
  /** The title must have none of these in it. */
  exclude?: string[]
  minMinutes?: number
  maxMinutes?: number
}

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

/** Checks rules sent by a person, and drops the empty ones. Null when nothing is left. */
export function cleanRules(input: unknown): EpisodeRules | null {
  if (input == null) return null
  const b = input as Record<string, unknown>
  const out: EpisodeRules = {}
  for (const key of ['include', 'exclude'] as const) {
    if (b[key] == null) continue
    if (!Array.isArray(b[key]) || b[key].length > 30 || b[key].some((w) => typeof w !== 'string' || w.length > 100)) throw bad(`${key} must be a list of up to 30 words or phrases`)
    const words = [...new Set((b[key] as string[]).map((w) => w.trim()).filter(Boolean))]
    if (words.length) out[key] = words
  }
  for (const key of ['minMinutes', 'maxMinutes'] as const) {
    if (b[key] == null) continue
    const n = Number(b[key])
    if (!Number.isInteger(n) || n < 0 || n > 1440) throw bad(`${key} must be a whole number from 0 to 1440`)
    if (n) out[key] = n
  }
  return Object.keys(out).length ? out : null
}

export function matchesRules(episode: { title: string; durationSec?: number | null }, rules: EpisodeRules | null): boolean {
  if (!rules) return true
  const title = episode.title.toLowerCase()
  const has = (w: string) => title.includes(w.toLowerCase())
  if (rules.include?.length && !rules.include.some(has)) return false
  if (rules.exclude?.some(has)) return false
  // A feed that gives no length can't fail a rule about it.
  const length = episode.durationSec
  if (!length) return true
  return length >= (rules.minMinutes ?? 0) * 60 && (!rules.maxMinutes || length <= rules.maxMinutes * 60)
}
