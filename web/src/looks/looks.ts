/**
 * A look changes how the whole app is built up: what books stand on, what the menu is made of, the
 * type and the layout. It sits above the colour theme, and every look takes its colours from
 * whichever theme is on. E-ink mode switches looks off.
 */
export const LOOKS = ['modern', 'library', 'old-books', 'card-catalogue', 'comic', 'tape-shelf', 'gallery'] as const
export type Look = (typeof LOOKS)[number]

const KEY = 'look'

export const isLook = (v: unknown): v is Look => LOOKS.includes(v as Look)

export function applyLook(look: Look, root: HTMLElement = document.documentElement): void {
  root.dataset.look = look
}

export function initialLook(): Look {
  const saved = localStorage.getItem(KEY)
  return isLook(saved) ? saved : 'modern'
}

export const saveLook = (look: Look): void => localStorage.setItem(KEY, look)
