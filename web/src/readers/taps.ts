import { tapAt } from '@biblionox/api-client'
import { readerPrefs } from '../lib/prefs'

const BAR = 'reader-bar'

/** Puts the reader's bar away, or brings it back. */
export const toggleBar = () => void document.dispatchEvent(new Event(BAR))

export function onToggleBar(run: () => void): () => void {
  document.addEventListener(BAR, run)
  return () => document.removeEventListener(BAR, run)
}

/** Something on the page that has a use for the click itself. */
const busy = (target: EventTarget | null) => !!(target as Element | null)?.closest?.('a, button, input, select, textarea, label, summary, audio, video')

/** Does what a click on the page is set to do, if anything. x and y are where it is in the window. */
export function tapPage(e: MouseEvent, x: number, y: number, page: DOMRect, rtl: boolean, turn: (to: 'next' | 'prev') => void) {
  const { taps } = readerPrefs()
  const doc = (e.target as Node | null)?.ownerDocument
  if (!taps || e.button !== 0 || e.defaultPrevented || busy(e.target) || doc?.getSelection()?.toString()) return
  const action = tapAt(taps, x - page.left, y - page.top, page.width, page.height, rtl)
  if (action === 'menu') toggleBar()
  else if (action !== 'none') turn(action)
}
