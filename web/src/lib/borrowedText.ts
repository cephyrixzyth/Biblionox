import { catalogue } from '../i18n'
import en from '../i18n/locales/en/borrowed.json'

export type BorrowedKey = keyof typeof en

/** Text of the page of books borrowed from elsewhere. */
export const bt = catalogue<BorrowedKey>('borrowed', en)
