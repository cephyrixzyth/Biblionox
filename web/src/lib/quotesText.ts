import { catalogue } from '../i18n'
import en from '../i18n/locales/en/quotes.json'

export type QuotesKey = keyof typeof en

/** Text of keeping a quote on a book's page. */
export const qt = catalogue<QuotesKey>('quotes', en)
