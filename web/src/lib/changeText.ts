import { catalogue } from '../i18n'
import en from '../i18n/locales/en/changes.json'

export type ChangeKey = keyof typeof en

/** Text of the list of changes to a book's details. */
export const changeText = catalogue<ChangeKey>('changes', en)
