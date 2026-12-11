import { Op } from 'sequelize'
import { PushDevice } from '../model/index.js'
import type { Message } from './channels.js'

/**
 * Push to the phone apps goes through Expo's push service, which hands it to Apple and Google.
 * PUSH_NOTIFICATIONS=off stops it; =private sends only "Biblionox has news" so no book titles
 * leave the server. EXPO_PUSH_URL points at another relay; EXPO_ACCESS_TOKEN signs the requests
 * when the Expo project requires it.
 */
export function pushMode(): 'on' | 'private' | 'off' {
  const v = (process.env.PUSH_NOTIFICATIONS ?? 'on').toLowerCase()
  return v === 'off' || v === 'private' ? v : 'on'
}

const pushUrl = () => process.env.EXPO_PUSH_URL || 'https://exp.host/--/api/v2/push/send'

export const isPushToken = (t: unknown): t is string => typeof t === 'string' && /^Expo(nent)?PushToken\[[\w-]{10,200}\]$/.test(t)

interface Ticket {
  status: 'ok' | 'error'
  message?: string
  details?: { error?: string }
}

/** Sends one message to these tokens. Tokens the service says are gone are forgotten. Returns how many were accepted. */
export async function sendPush(tokens: string[], m: Message & { link: string | null; unread?: number }): Promise<number> {
  const mode = pushMode()
  if (mode === 'off' || !tokens.length) return 0
  let accepted = 0
  const errors: string[] = []
  for (let i = 0; i < tokens.length; i += 100) {
    const batch = tokens.slice(i, i + 100)
    const messages = batch.map((to) => ({
      to,
      title: mode === 'private' ? 'Biblionox' : m.title,
      body: mode === 'private' ? 'You have a new notification.' : (m.body ?? undefined),
      sound: 'default',
      channelId: 'default',
      ...(typeof m.unread === 'number' ? { badge: m.unread } : {}),
      data: { event: m.event, link: m.link }
    }))
    const res = await fetch(pushUrl(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(process.env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` } : {})
      },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(20_000)
    })
    if (!res.ok) throw new Error(`The push service answered ${res.status}`)
    const tickets = ((await res.json()) as { data?: Ticket[] }).data ?? []
    const gone: string[] = []
    tickets.forEach((t, n) => {
      if (t.status === 'ok') accepted++
      else if (t.details?.error === 'DeviceNotRegistered') gone.push(batch[n])
      else errors.push(t.message ?? t.details?.error ?? 'refused')
    })
    if (gone.length) await PushDevice.destroy({ where: { token: { [Op.in]: gone } } })
  }
  // A message refused for every phone is worth a retry; some refused is not.
  if (!accepted && errors.length) throw new Error(`Push refused: ${errors[0]}`)
  return accepted
}
