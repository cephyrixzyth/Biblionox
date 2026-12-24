/** Visible text for the first-run walkthrough. */
import { catalogue } from '../i18n'
import en from '../i18n/locales/en/tour.json'

export type TourKey = keyof typeof en

export const w = catalogue<TourKey>('tour', en)
