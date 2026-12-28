import { catalogue } from '../i18n'
import en from '../i18n/locales/en/own.json'

export type OwnKey = keyof typeof en

/** Text of a person's own details, reminders, citations and spending. */
export const own = catalogue<OwnKey>('own', en)
