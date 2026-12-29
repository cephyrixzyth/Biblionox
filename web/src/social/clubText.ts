/** Visible text for a reading group's vote and meeting, and for comparing taste. */
import { catalogue } from '../i18n'
import en from '../i18n/locales/en/club.json'

export const c = catalogue<keyof typeof en>('club', en)
