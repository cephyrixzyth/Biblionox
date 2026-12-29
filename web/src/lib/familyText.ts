import { catalogue } from '../i18n'
import en from '../i18n/locales/en/family.json'

export type FamilyKey = keyof typeof en

/** Text of children's reading limits, stickers and the page for their parents. */
export const fa = catalogue<FamilyKey>('family', en)
