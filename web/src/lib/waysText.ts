import { catalogue } from '../i18n'
import en from '../i18n/locales/en/ways.json'

/** Text for the ways books get in and are found: classes, web articles, serials, catalogues, conversion. */
export const ways = catalogue<keyof typeof en>('ways', en)
export type WaysKey = keyof typeof en
