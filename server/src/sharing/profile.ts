import { canSeeWork, filterVisibleWorkIds, type Access } from '../auth/access.js'
import { Read, WorkUserState } from '../model/index.js'

/** What a profile link can show. Books marked private are never among them. */
export const PROFILE_PARTS = ['reading', 'finished', 'favourites', 'ratings'] as const
type ProfilePart = (typeof PROFILE_PARTS)[number]

/** Shown under each heading; the numbers count them all. */
const MOST = 60

export interface Profile {
  /** Chosen for the page, so it needn't be the name they sign in with. */
  name: string
  parts: ProfilePart[]
}

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

export function readProfile(given: unknown): Profile {
  const { name, parts } = (given ?? {}) as { name?: unknown; parts?: unknown }
  const shown = typeof name === 'string' ? name.trim() : ''
  if (!shown || shown.length > 60) throw bad('Give the name to show, in 60 characters or fewer')
  const wanted = Array.isArray(parts) ? PROFILE_PARTS.filter((p) => parts.includes(p)) : []
  // Ratings go with the books listed; alone they would show nothing.
  if (!wanted.some((p) => p !== 'ratings')) throw bad('Choose what the page shows')
  return { name: shown, parts: wanted }
}

export const profileOf = (stored: unknown): Profile | null => (typeof stored === 'string' && stored ? (JSON.parse(stored) as Profile) : null)

export interface ProfileBooks {
  reading: string[]
  finished: string[]
  favourites: string[]
  finishedCount: number
  thisYear: number
  ratings: Map<string, number>
}

/** Whether one book is on it, for its cover. */
export async function profileShows(profile: Profile, access: Access, workId: string): Promise<boolean> {
  const mine = { userId: access.userId, workId }
  const state = await WorkUserState.findOne({ where: mine })
  if (state?.get('private') || !(await canSeeWork(access, workId))) return false
  if (profile.parts.includes('reading') && state?.get('status') === 'reading') return true
  if (profile.parts.includes('favourites') && state?.get('favourite')) return true
  return profile.parts.includes('finished') && (await Read.count({ where: { ...mine, outcome: 'finished' } })) > 0
}

/** The books a profile shows now, the latest first, as far as its owner may still see them. */
export async function profileBooks(profile: Profile, access: Access, now = new Date()): Promise<ProfileBooks> {
  const userId = access.userId
  const has = (p: ProfilePart) => profile.parts.includes(p)
  const states = await WorkUserState.findAll({ attributes: ['workId', 'status', 'favourite', 'rating', 'private'], where: { userId }, order: [['updatedAt', 'DESC'], ['workId', 'ASC']] })
  const reads = has('finished') ? await Read.findAll({ attributes: ['workId', 'finishedAt'], where: { userId, outcome: 'finished' } }) : []
  // Sorted here: databases differ on where a read without a day goes. It goes last.
  const when = (r: Read) => (r.get('finishedAt') ? new Date(r.get('finishedAt') as Date).getTime() : 0)
  reads.sort((a, b) => when(b) - when(a))
  const hidden = new Set(states.filter((s) => s.get('private')).map((s) => s.get('workId') as string))
  const visible = async (ids: string[]) => filterVisibleWorkIds(access, [...new Set(ids)].filter((id) => !hidden.has(id)))
  const work = (rows: { get(key: string): unknown }[]) => rows.map((r) => r.get('workId') as string)

  const finished = await visible(work(reads))
  const year = now.getUTCFullYear()
  const recent = new Set(work(reads.filter((r) => r.get('finishedAt') && new Date(r.get('finishedAt') as Date).getUTCFullYear() === year)))
  const reading = has('reading') ? await visible(work(states.filter((s) => s.get('status') === 'reading'))) : []
  const favourites = has('favourites') ? await visible(work(states.filter((s) => s.get('favourite')))) : []
  return {
    reading: reading.slice(0, MOST),
    finished: finished.slice(0, MOST),
    favourites: favourites.slice(0, MOST),
    finishedCount: finished.length,
    thisYear: finished.filter((id) => recent.has(id)).length,
    ratings: new Map(has('ratings') ? states.filter((s) => s.get('rating') != null).map((s) => [s.get('workId') as string, s.get('rating') as number]) : [])
  }
}
