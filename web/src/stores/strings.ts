/** Visible text for the store purchases page. */
import { catalogue } from '../i18n'
import en from '../i18n/locales/en/stores.json'

export type StoreKey = keyof typeof en

export const st = catalogue<StoreKey>('stores', en)

export const storeLabel = (store: string) => (`store.${store}` in en ? st(`store.${store}` as StoreKey) : store)
export const when = (d: string | null) => (d ? new Date(d).toLocaleString() : '')
