import { currentLocale } from '../i18n'

/** "en" as "English", in the interface's language; what the browser doesn't know stays as written. */
export function languageName(code: string) {
  try {
    return new Intl.DisplayNames([currentLocale() === 'qps' ? 'en' : currentLocale()], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}
