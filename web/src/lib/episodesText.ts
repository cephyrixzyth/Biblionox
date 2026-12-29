import { catalogue } from '../i18n'
import en from '../i18n/locales/en/episodes.json'

/** Text of who is in a podcast, supporting it, and video episodes. */
export const ep = catalogue<keyof typeof en>('episodes', en)

/** A role in words; one we have no words for is shown as the show wrote it. */
export const roleName = (role: string) => (`role.${role}` in en ? ep(`role.${role}` as keyof typeof en) : role)
