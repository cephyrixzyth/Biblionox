import { catalogue } from '../i18n'
import en from '../i18n/locales/en/marks.json'

export type MarksKey = keyof typeof en

/** Text of highlight styles, printed pages, the clock and the magnifier. */
export const mk = catalogue<MarksKey>('marks', en)
