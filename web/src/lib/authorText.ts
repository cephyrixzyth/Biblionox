import { catalogue } from '../i18n'
import en from '../i18n/locales/en/author.json'

export type AuthorKey = keyof typeof en

/** Text of an author's picture, life and prizes. */
export const au = catalogue<AuthorKey>('author', en)
