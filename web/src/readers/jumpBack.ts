import type { RelocateDetail, View } from 'foliate-js/view.js'

/** Less than this share of the book is the same place, give or take a page. */
const SAME = 0.002
/** Milliseconds a jump may take to land and settle; a new place told later is a page turn. */
const LATE = 2000
/** Pages read after a jump before the way back is dropped. */
const SETTLED = 5

/**
 * Watches a book for jumps: contents, a link, a search hit. `onJump` gets the place left behind,
 * or null once there is nothing to go back to. Jumping on from a jump keeps the first place.
 */
export function watchJumps(view: View, onJump: (from: RelocateDetail | null) => void) {
  let from: RelocateDetail | null = null
  // Closing a panel lays the pages out again, which tells the place several times over: only a
  // new place, once things have settled, is a page read.
  let turns = 0
  let since = 0
  let seen = 0
  const set = (place: RelocateDetail | null) => {
    from = place
    turns = 0
    since = Date.now()
    seen = view.lastLocation?.fraction ?? 0
    onJump(place)
  }
  // A jump under way: the book tells its new place before or after it says it has got there.
  let leaving: { place: RelocateDetail; at: number } | null = null
  const landed = () => {
    const now = view.lastLocation
    if (!leaving || !now || Math.abs(now.fraction - leaving.place.fraction) <= SAME) return false
    const { place, at } = leaving
    leaving = null
    if (Date.now() - at > LATE) return false
    set(from ?? place)
    return true
  }
  const go = view.goTo.bind(view)
  view.goTo = async (target) => {
    leaving = view.lastLocation && { place: view.lastLocation, at: Date.now() }
    const done = await go(target)
    landed()
    return done
  }
  return {
    /** The book is at another place: a jump has landed, or a page was turned. */
    moved() {
      if (landed() || !from) return
      const now = view.lastLocation?.fraction ?? 0
      const read = now !== seen && Date.now() - since > LATE
      seen = now
      if (read && ++turns >= SETTLED) set(null)
    },
    async back() {
      const place = from
      if (!place) return
      await go(place.cfi)
      set(null)
    }
  }
}
