import type { TourKey } from './strings'

/** The walkthrough's two parts: running the server (admins only) and everyday use. */
export type TourPart = 'admin' | 'user'

/**
 * Raise a part's number when its steps change enough that people who took it should be offered it
 * again. The server remembers the number each person saw.
 */
export const TOUR_VERSION: Record<TourPart, number> = { admin: 1, user: 1 }

export interface TourStep {
  id: string
  part: TourPart
  title: TourKey
  text: TourKey
  /** Shown instead of `text` on phones, where there is no keyboard. */
  phoneText?: TourKey
  /** The page to show behind the step: "home" or a menu page id. */
  page?: string
  /** What to point at, as a CSS selector. Without one, or when it isn't on screen, the step sits mid-screen. */
  target?: string
  /** A menu section to open and point at. On phones the menu slides in for it. */
  group?: string
}

const STEPS: TourStep[] = [
  { id: 'adminStart', part: 'admin', title: 'step.adminStart.title', text: 'step.adminStart.text', page: 'admin', target: '#main' },
  { id: 'adminPeople', part: 'admin', title: 'step.adminPeople.title', text: 'step.adminPeople.text', page: 'admin', target: '#main' },
  { id: 'adminManage', part: 'admin', title: 'step.adminManage.title', text: 'step.adminManage.text', group: 'manage' },
  { id: 'adminGet', part: 'admin', title: 'step.adminGet.title', text: 'step.adminGet.text', group: 'get' },
  { id: 'adminSettings', part: 'admin', title: 'step.adminSettings.title', text: 'step.adminSettings.text', group: 'settings' },
  { id: 'home', part: 'user', title: 'step.home.title', text: 'step.home.text', page: 'home', target: '#main' },
  { id: 'search', part: 'user', title: 'step.search.title', text: 'step.search.text', phoneText: 'step.searchPhone.text', target: '.appbar-search' },
  { id: 'library', part: 'user', title: 'step.library.title', text: 'step.library.text', page: 'library', target: '#main' },
  { id: 'book', part: 'user', title: 'step.book.title', text: 'step.book.text' },
  { id: 'browse', part: 'user', title: 'step.browse.title', text: 'step.browse.text', group: 'browse' },
  { id: 'you', part: 'user', title: 'step.you.title', text: 'step.you.text', group: 'you' },
  { id: 'get', part: 'user', title: 'step.get.title', text: 'step.get.text', group: 'get' },
  { id: 'comics', part: 'user', title: 'step.comics.title', text: 'step.comics.text', group: 'comics' },
  { id: 'devices', part: 'user', title: 'step.devices.title', text: 'step.devices.text', page: 'devices', target: '#main' },
  { id: 'notifications', part: 'user', title: 'step.notifications.title', text: 'step.notifications.text', target: '.appbar .bell' },
  { id: 'preferences', part: 'user', title: 'step.preferences.title', text: 'step.preferences.text', page: 'preferences', target: '#main' },
  { id: 'profile', part: 'user', title: 'step.profile.title', text: 'step.profile.text', target: '.account-menu' }
]

/** The steps of the chosen parts, server setup first. */
export const stepsFor = (parts: TourPart[]): TourStep[] => STEPS.filter((s) => parts.includes(s.part))

/** The parts that apply to a person: everyone gets everyday use, admins also the server part. */
export const partsFor = (role: string): TourPart[] => (role === 'admin' ? ['admin', 'user'] : ['user'])

/** Parts this person hasn't seen at their current version. `seen` comes from the server. */
export function unseenParts(role: string, seen: Record<string, number> | null | undefined): TourPart[] {
  // Null: the server owner turned the walkthrough off. Undefined: an older server that can't remember.
  if (!seen) return []
  return partsFor(role).filter((p) => (seen[p] ?? 0) < TOUR_VERSION[p])
}

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Where the step's card goes: beside a small target (right, below, above, left, whichever fits),
 * inside the corner of a large one such as the page, and mid-screen when there is no target.
 */
export function placeCard(target: Box | null, card: { width: number; height: number }, view: { width: number; height: number }, gap = 14): { left: number; top: number } {
  const edge = 12
  const clampX = (x: number) => Math.max(edge, Math.min(x, view.width - card.width - edge))
  const clampY = (y: number) => Math.max(edge, Math.min(y, view.height - card.height - edge))
  if (!target) return { left: clampX((view.width - card.width) / 2), top: clampY((view.height - card.height) / 2) }
  const right = target.left + target.width
  const bottom = target.top + target.height
  if (target.width * target.height > 0.35 * view.width * view.height) {
    return { left: clampX(Math.min(right, view.width) - card.width - 24), top: clampY(Math.min(bottom, view.height) - card.height - 24) }
  }
  if (right + gap + card.width + edge <= view.width) return { left: right + gap, top: clampY(target.top) }
  if (bottom + gap + card.height + edge <= view.height) return { left: clampX(target.left + target.width - card.width), top: bottom + gap }
  if (target.top - gap - card.height >= edge) return { left: clampX(target.left), top: target.top - gap - card.height }
  if (target.left - gap - card.width >= edge) return { left: target.left - gap - card.width, top: clampY(target.top) }
  // Nowhere beside it: the far half of the screen, so the target stays in sight.
  const upperHalf = target.top + target.height / 2 < view.height / 2
  return { left: clampX((view.width - card.width) / 2), top: upperHalf ? view.height - card.height - edge : edge }
}
