import { catalogue } from '../i18n'
import en from '../i18n/locales/en/comfort.json'

export type ComfortKey = keyof typeof en

/** Text of the comfort menu in the readers and the page's own colours and spacing. */
export const cft = catalogue<ComfortKey>('comfort', en)
