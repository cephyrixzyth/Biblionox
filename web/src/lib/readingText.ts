import { catalogue } from '../i18n'
import en from '../i18n/locales/en/reading.json'

export type ReadingKey = keyof typeof en

/** Text of the reading extras: impressions, challenges, speed reading, sounds and shelf checks. */
export const rt = catalogue<ReadingKey>('reading', en)
