import { catalogue } from '../i18n'
import en from '../i18n/locales/en/sitting.json'

export type SittingKey = keyof typeof en

/** Text of the note after a sitting, and of how it felt. */
export const sit = catalogue<SittingKey>('sitting', en)
