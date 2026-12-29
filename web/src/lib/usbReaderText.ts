import { catalogue } from '../i18n'
import en from '../i18n/locales/en/usb-reader.json'

/** Text of copying books to an e-reader by USB. */
export const ur = catalogue<keyof typeof en>('usb-reader', en)
