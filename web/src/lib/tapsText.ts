import { catalogue } from '../i18n'
import en from '../i18n/locales/en/taps.json'

export type TapsKey = keyof typeof en

/** Text of the settings for taps on the page. */
export const tp = catalogue<TapsKey>('taps', en)
