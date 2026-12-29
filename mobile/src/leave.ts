import type { BiblionoxClient } from '@biblionox/api-client'
import { stopAlarm } from './alarm'
import { forgetLock } from './lock'
import { flushQueue } from './progress'
import { pauseListening } from './resume'
import { syncContinueWidget } from './widgets/sync'

/**
 * Signs out. Before the sign-in is given up: stop the book, which saves its place, and send any
 * places still waiting, for a few seconds at most. What can't be sent stays on the phone for this
 * person's next sign-in.
 */
export async function leave(client: BiblionoxClient, signOut: () => Promise<void>) {
  await pauseListening().catch(() => undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([flushQueue(client).catch(() => undefined), new Promise((done) => (timer = setTimeout(done, 5000)))])
  clearTimeout(timer)
  await signOut()
  // The lock belongs to the one who set it.
  await forgetLock()
  await stopAlarm()
  // The home screen widget would go on showing this person's books.
  syncContinueWidget([])
}
