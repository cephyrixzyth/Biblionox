import { catalogue } from '../i18n'
import en from '../i18n/locales/en/evening.json'

export type EveningKey = keyof typeof en

/** Text of the warm tint, the theme for the night, enlarged pictures and a few small reader extras. */
export const ev = catalogue<EveningKey>('evening', en)
