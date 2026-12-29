import { catalogue } from '../i18n'
import en from '../i18n/locales/en/order.json'

export type OrderKey = keyof typeof en

/** Text of putting a shelf in order, and of playing one through as a setlist. */
export const ot = catalogue<OrderKey>('order', en)
