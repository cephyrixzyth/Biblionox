import { catalogue } from '../i18n'
import en from '../i18n/locales/en/shows.json'

export type ShowsKey = keyof typeof en

/** Text of folders, priority, rules and private feeds for podcasts. */
export const sh = catalogue<ShowsKey>('shows', en)
