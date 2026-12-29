import { catalogue } from '../i18n'
import en from '../i18n/locales/en/listening.json'

export type ListeningKey = keyof typeof en

/** Text of undoing a jump, the bedtime timer and the big-button player. */
export const ls = catalogue<ListeningKey>('listening', en)
