import type { BiblionoxClient } from '@biblionox/api-client'
import { deviceName } from '../session'

const LOCAL_KEY = 'biblionox.episode.'

export interface EpisodePosition {
  fraction: number
  positionSec?: number
  durationSec?: number
  finished?: boolean
}

/** The last place this browser saw in an episode, for when the server can't be reached. */
export function localEpisodePosition(episodeId: string): EpisodePosition | null {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY + episodeId) ?? 'null')
  } catch {
    return null
  }
}

/** Saves the place in a podcast episode at most every `intervalMs`, and at once on flush(). */
export function episodeSaver(client: BiblionoxClient, episodeId: string, intervalMs = 10000) {
  let pending: EpisodePosition | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let last = 0

  async function send() {
    timer = null
    if (!pending) return
    const p = pending
    pending = null
    last = Date.now()
    try {
      await client.saveEpisodeProgress(episodeId, { positionSec: p.positionSec ?? 0, durationSec: p.durationSec ?? null, finished: !!p.finished, device: deviceName() })
    } catch {
      // Kept locally; the next save sends the newer place.
    }
  }

  return {
    update(u: EpisodePosition) {
      pending = u
      localStorage.setItem(LOCAL_KEY + episodeId, JSON.stringify(u))
      if (timer) return
      timer = setTimeout(send, Math.max(0, intervalMs - (Date.now() - last)))
    },
    flush() {
      if (timer) clearTimeout(timer)
      return send()
    }
  }
}
