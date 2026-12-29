import { catalogue } from '../i18n'
import en from '../i18n/locales/en/parts.json'

export type PartsKey = keyof typeof en

/** Text of the stories inside a book. */
export const pt = catalogue<PartsKey>('parts', en)
