import type { BiblionoxClient } from '@biblionox/api-client'
import { audioBook, audioHoldings } from './player/book'
import { playBook, playerState, togglePlay } from './player/controller'
import { bestPosition } from './progress'

/**
 * Carries on with the audiobook most recently listened to: the one loaded in the player, or
 * else the first audiobook on the server's Continue list. Returns its work id, or null.
 */
export async function resumeListening(client: BiblionoxClient): Promise<string | null> {
  const loaded = playerState().book
  if (loaded) {
    if (!playerState().playing) await togglePlay()
    return loaded.workId
  }
  const { works } = await client.continueList()
  for (const summary of works) {
    if (!summary.formats.includes('audiobook')) continue
    const work = await client.work(summary.id)
    const holding = audioHoldings(work)[0]
    if (!holding) continue
    const pos = bestPosition(holding.id, work.progress?.[holding.id])
    await playBook(client, audioBook(work, holding), pos.positionSec ?? 0)
    return work.id
  }
  return null
}

export async function pauseListening(): Promise<void> {
  if (playerState().playing) await togglePlay()
}
