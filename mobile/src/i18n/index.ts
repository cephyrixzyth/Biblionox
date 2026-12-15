import en from './en.json'
import es from './es.json'

/**
 * Interface text. The phone follows the device's language when the app has it, else English;
 * a missing key falls back to English. Counts pick a plural form ("key_one") by the language's rules.
 */
export type StringKey = keyof typeof en
type Table = Record<string, string>

const CATALOGUES: Record<string, Table> = { en, es }

/**
 * Which plural form each language uses. Written out because the app's JavaScript engine on Android
 * has no Intl.PluralRules. Every catalogue needs a line here.
 */
const PLURALS: Record<string, (n: number) => string> = {
  en: (n) => (n === 1 ? 'one' : 'other'),
  es: (n) => (n === 1 ? 'one' : 'other')
}

export function deviceLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || 'en'
  } catch {
    return 'en'
  }
}

export function pickLocale(tag: string): string {
  const base = tag.toLowerCase().split('-')[0]
  return base in CATALOGUES ? base : 'en'
}

let locale = pickLocale(deviceLocale())

/** For tests, and for a language chosen on the server. */
export function setLocale(tag: string) {
  locale = pickLocale(tag)
}

export const currentLocale = () => locale

function lookup(table: Table | undefined, key: string, vars: Record<string, string | number>) {
  if (!table) return undefined
  if (typeof vars.count === 'number') {
    const form = table[`${key}_${PLURALS[locale](vars.count)}`]
    if (form !== undefined) return form
  }
  return table[key]
}

/** Looks up a UI string; every visible string goes through here. */
export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  const text = lookup(CATALOGUES[locale], key, vars) ?? lookup(en, key, vars) ?? key
  return text.replace(/\{(\w+)\}/g, (_, name: string) => (name in vars ? String(vars[name]) : `{${name}}`))
}
