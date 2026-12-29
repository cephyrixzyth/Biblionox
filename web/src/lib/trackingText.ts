import { catalogue } from '../i18n'
import en from '../i18n/locales/en/tracking.json'

export type TrackingKey = keyof typeof en

/** Text of logging by hand, finish-by dates and goals of every kind. */
export const trk = catalogue<TrackingKey>('tracking', en)
