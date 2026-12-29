import { AVERAGE_SECONDS, CHARS_PER_PAGE, sizedReading } from './pace.js'

/** Letters, spaces and marks to a word, on the average. */
const CHARS_PER_WORD = 6

/** How fast this person reads ebooks, from sittings in books of a known size. */
export async function readingSpeed(userId: string) {
  const { seconds, chars } = await sizedReading(userId)
  const hours = Math.round(seconds / 360) / 10
  if (seconds < AVERAGE_SECONDS) return { wordsPerMinute: null, pagesPerHour: null, hours }
  return { wordsPerMinute: Math.round((chars / CHARS_PER_WORD / seconds) * 60), pagesPerHour: Math.round((chars / CHARS_PER_PAGE / seconds) * 3600), hours }
}
