/** What a tap on a part of the page does. next and prev follow the way the book reads. */
export const TAP_ACTIONS = ['prev', 'menu', 'next', 'none'] as const
export type TapAction = (typeof TAP_ACTIONS)[number]

/** The page in three rows of three, from the top left, for a book read left to right. */
export type TapMap = TapAction[]

const rows = (...r: [TapAction, TapAction, TapAction][]): TapMap => r.flat()

export const TAP_LAYOUTS = {
  /** Back on the left, on at the right, the controls in the middle. */
  sides: rows(['prev', 'menu', 'next'], ['prev', 'menu', 'next'], ['prev', 'menu', 'next']),
  /** On nearly everywhere, for the thumb of the hand holding it: back at the left edge, the controls along the top. */
  onehand: rows(['menu', 'menu', 'menu'], ['prev', 'next', 'next'], ['prev', 'next', 'next']),
  /** Back along the top, on along the bottom, the controls between them. */
  updown: rows(['prev', 'prev', 'prev'], ['menu', 'menu', 'menu'], ['next', 'next', 'next'])
} as const satisfies Record<string, TapMap>
export type TapLayout = keyof typeof TAP_LAYOUTS

/** A saved layout, or null when it isn't a whole one of actions known here. */
export function cleanTaps(v: unknown): TapMap | null {
  return Array.isArray(v) && v.length === 9 && v.every((a) => TAP_ACTIONS.includes(a as TapAction)) ? (v as TapMap) : null
}

/** The name of a layout, or "own" for one put together by hand. */
export function tapLayoutOf(taps: TapMap): TapLayout | 'own' {
  return (Object.keys(TAP_LAYOUTS) as TapLayout[]).find((k) => TAP_LAYOUTS[k].every((a, i) => a === taps[i])) ?? 'own'
}

const third = (at: number, size: number) => Math.min(2, Math.max(0, Math.floor((at / (size || 1)) * 3)))

/** What a tap at this spot does. In a right-to-left book the page is mirrored. */
export function tapAt(taps: TapMap, x: number, y: number, width: number, height: number, rtl = false): TapAction {
  const column = third(x, width)
  return taps[third(y, height) * 3 + (rtl ? 2 - column : column)]
}
