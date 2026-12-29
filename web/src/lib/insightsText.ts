import { catalogue } from '../i18n'
import en from '../i18n/locales/en/insights.json'

export type InsightsKey = keyof typeof en

/** Text of the breakdown of reading time, personal records and the month page. */
export const ins = catalogue<InsightsKey>('insights', en)
