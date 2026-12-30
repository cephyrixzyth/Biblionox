import type { NarrationCast } from '@biblionox/api-client'

/** The voice of each character. An empty one is the narrator's. */
export interface CastChoice {
  people: { name: string; lines: number; voice: string }[]
  others: string
}

/** A first go at it: the voices the narrator doesn't have, dealt out in turn to those who speak most. */
export function spread(people: { name: string; lines: number }[], voices: string[], narrator: string): CastChoice {
  const free = voices.filter((v) => v !== narrator)
  return { people: people.map((p, i) => ({ ...p, voice: free.length ? free[i % free.length] : '' })), others: '' }
}

export const castOf = (c: CastChoice): NarrationCast => ({ people: c.people.filter((p) => p.voice).map(({ name, voice }) => ({ name, voice })), others: c.others || null })
