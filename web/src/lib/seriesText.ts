import { catalogue } from '../i18n'
import en from '../i18n/locales/en/series.json'

export type SeriesKey = keyof typeof en

/** Text of series that are part of other series. */
export const se = catalogue<SeriesKey>('series', en)
