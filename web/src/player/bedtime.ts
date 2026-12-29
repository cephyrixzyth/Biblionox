import { during } from '../lib/evening'
import type { ReaderPrefs } from '../lib/prefs'

/** The minutes a sleep timer should start with now, or null outside bedtime. */
export const bedtimeMinutes = (b: ReaderPrefs['bedtime'], now: Date): number | null => (b.on && during(b.from, b.to, now) ? b.minutes : null)
