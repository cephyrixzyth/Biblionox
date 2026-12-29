import { Setting } from '../model/index.js'

/** The ways other apps can reach the library, each of which an admin can turn off. */
export const OUTSIDE_APIS = ['comics', 'managers', 'assistants', 'podcasts'] as const
export type OutsideApi = (typeof OUTSIDE_APIS)[number]
export type OutsideSettings = Record<OutsideApi, boolean>

const KEY = 'outside'
const DEFAULTS: OutsideSettings = { comics: true, managers: true, assistants: true, podcasts: true }
let cached: OutsideSettings | null = null

export function resetOutsideSettingsCache() {
  cached = null
}

export async function outsideSettings(): Promise<OutsideSettings> {
  if (cached) return cached
  let stored: Partial<OutsideSettings> = {}
  try {
    stored = JSON.parse(((await Setting.findByPk(KEY))?.get('value') as string | undefined) ?? '{}') as Partial<OutsideSettings>
  } catch {
    // An unreadable value counts as never set.
  }
  cached = { ...DEFAULTS }
  for (const api of OUTSIDE_APIS) if (typeof stored[api] === 'boolean') cached[api] = stored[api]
  return cached
}

export async function saveOutsideSettings(input: unknown): Promise<OutsideSettings> {
  const next = { ...(await outsideSettings()) }
  const given = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  for (const api of OUTSIDE_APIS) {
    if (given[api] === undefined) continue
    if (typeof given[api] !== 'boolean') throw new Error(`${api} must be true or false`)
    next[api] = given[api]
  }
  await Setting.upsert({ key: KEY, value: JSON.stringify(next) })
  cached = next
  return next
}
