import { catalogue } from '../i18n'
import en from '../i18n/locales/en/wish.json'

export type WishKey = keyof typeof en

/** Text of asking for a book in one's own words. */
export const wt = catalogue<WishKey>('wish', en)
