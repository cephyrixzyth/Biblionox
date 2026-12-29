/**
 * Everything Biblionox can notify about. "admins" events go to admins, "requester" events to the
 * person the event is about (the caller names them), "everyone" events to every user who wants them.
 */
export const NOTIFY_EVENTS = {
  'request.new': { audience: 'admins', push: true },
  'request.approved': { audience: 'requester', push: true },
  'request.ready': { audience: 'requester', push: true },
  'request.declined': { audience: 'requester', push: true },
  'library.added': { audience: 'everyone', push: false },
  'comics.new-chapters': { audience: 'everyone', push: true },
  'serial.new-chapters': { audience: 'requester', push: true },
  'loan.due': { audience: 'admins', push: true },
  'library.due': { audience: 'requester', push: true },
  'store.added': { audience: 'admins', push: false },
  'store.attention': { audience: 'admins', push: true },
  'job.failed': { audience: 'admins', push: true },
  'reading.reminder': { audience: 'requester', push: true },
  'narration.ready': { audience: 'requester', push: true },
  'social.recommendation': { audience: 'requester', push: true },
  'social.together': { audience: 'requester', push: true },
  'social.comment': { audience: 'requester', push: true },
  'social.like': { audience: 'requester', push: false },
  'social.follow': { audience: 'requester', push: false },
  'account.sign-in': { audience: 'requester', push: true },
  'social.finished': { audience: 'requester', push: false },
  'server.message': { audience: 'admins', push: false },
  test: { audience: 'requester', push: true }
} as const satisfies Record<string, { audience: 'admins' | 'requester' | 'everyone'; push: boolean }>

export type NotifyEvent = keyof typeof NOTIFY_EVENTS
export const isNotifyEvent = (e: unknown): e is NotifyEvent => typeof e === 'string' && Object.hasOwn(NOTIFY_EVENTS, e)

/** The events a person with this role can get, in a stable order. */
export function eventsFor(role: string): NotifyEvent[] {
  return (Object.keys(NOTIFY_EVENTS) as NotifyEvent[]).filter((e) => e !== 'test' && (NOTIFY_EVENTS[e].audience !== 'admins' || role === 'admin'))
}

export interface NotifyPrefs {
  /** Events shown in the app's notification list. */
  inApp: Partial<Record<NotifyEvent, boolean>>
  /** Events sent to the person's phones. */
  push: Partial<Record<NotifyEvent, boolean>>
}

export function wants(prefs: NotifyPrefs, where: 'inApp' | 'push', event: NotifyEvent): boolean {
  if (event === 'test') return true
  const set = prefs[where]?.[event]
  if (typeof set === 'boolean') return set
  return where === 'inApp' ? true : NOTIFY_EVENTS[event].push
}

export function cleanPrefs(input: unknown, role: string): NotifyPrefs {
  const out: NotifyPrefs = { inApp: {}, push: {} }
  const raw = (input ?? {}) as Record<string, Record<string, unknown>>
  for (const where of ['inApp', 'push'] as const) {
    for (const e of eventsFor(role)) if (typeof raw[where]?.[e] === 'boolean') out[where][e] = raw[where][e] as boolean
  }
  return out
}
