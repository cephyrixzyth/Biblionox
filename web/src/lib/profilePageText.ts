import { catalogue } from '../i18n'
import en from '../i18n/locales/en/profile-page.json'

/** Text of the public page about someone's reading. */
export const pp = catalogue<keyof typeof en>('profile-page', en)
