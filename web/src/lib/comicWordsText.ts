import { catalogue } from '../i18n'
import en from '../i18n/locales/en/comic-words.json'

/** Text of translating the words in a comic page. */
export const cw = catalogue<keyof typeof en>('comic-words', en)
