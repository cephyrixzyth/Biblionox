/** Visible text for trackers, history imports and book details. */
import { catalogue } from '../i18n'
import en from '../i18n/locales/en/trackers.json'

export type TrackerKey = keyof typeof en

export const tr = catalogue<TrackerKey>('trackers', en)

export const when = (d: string | null) => (d ? new Date(d).toLocaleString() : '')
