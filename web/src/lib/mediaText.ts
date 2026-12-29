import { catalogue } from '../i18n'
import en from '../i18n/locales/en/media.json'

export type MediaKey = keyof typeof en

/** Text of the recordings and pictures on a book's page. */
export const mt = catalogue<MediaKey>('media', en)
