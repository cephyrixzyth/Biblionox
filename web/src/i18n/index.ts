import en from './locales/en/core.json'

/**
 * Interface text. English lives in locales/en/<area>.json and every other language in
 * locales/<code>/<area>.json with the same keys, so a translation platform can work on the folder
 * as it is. A missing key falls back to English. Counts pick a plural form: "key_one", "key_few"
 * and so on (Intl.PluralRules categories), with the plain key as the general form.
 */

export type StringKey = keyof typeof en
type Vars = Record<string, string | number>
type Table = Record<string, string>

export interface Language {
  code: string
  /** The language's name in itself. */
  name: string
}

/** Languages shipped with the app. Add one here when its folder exists under locales/. */
export const LANGUAGES: Language[] = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Español' }
]
/** A made-up language that stretches and accents every string, for checking layouts. */
export const PSEUDO: Language = { code: 'qps', name: 'Pseudo (layout test)' }

const RTL = new Set(['ar', 'he', 'fa', 'ur', 'yi', 'ps', 'dv', 'ckb', 'ug', 'sd'])
export const directionOf = (code: string): 'rtl' | 'ltr' => (RTL.has(code.split('-')[0].toLowerCase()) ? 'rtl' : 'ltr')

const STORAGE_KEY = 'biblionox.locale'
const loaders = import.meta.glob<{ default: Table }>('./locales/*/*.json')

let locale = 'en'
let active: Record<string, Table> = {}
let plurals = new Intl.PluralRules('en')

const PSEUDO_MAP: Record<string, string> = { a: 'á', e: 'é', i: 'í', o: 'ö', u: 'ü', A: 'Å', E: 'É', I: 'Î', O: 'Ø', U: 'Û', c: 'ç', n: 'ñ', y: 'ý' }
/** "[Šhöw möré ~~~]": accents outside {placeholders}, a third longer, bracketed to spot cut-off text. */
export function pseudo(s: string): string {
  const body = s.replace(/(\{[^}]*\})|([^{]+)/g, (_, ph: string, text: string) => ph ?? text.replace(/[aeiouAEIOUcny]/g, (ch) => PSEUDO_MAP[ch] ?? ch))
  return `[${body}${'~'.repeat(Math.ceil(s.length / 3))}]`
}

function fill(text: string, vars: Vars) {
  return text.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = vars[name]
    if (v === undefined) return `{${name}}`
    // Counts are written the local way (1,234 or 1.234); other numbers, such as years, as they are.
    return name === 'count' && typeof v === 'number' ? formatNumber(v) : String(v)
  })
}

function lookup(table: Table | undefined, key: string, vars: Vars): string | undefined {
  if (!table) return undefined
  if (typeof vars.count === 'number') {
    const form = table[`${key}_${plurals.select(vars.count)}`]
    if (form !== undefined) return form
  }
  return table[key]
}

/**
 * A lookup function for one area of the interface. English is passed in, so every key is
 * type-checked and the app works before any translation loads.
 */
export function catalogue<K extends string>(area: string, english: Record<K, string>) {
  return (key: K, vars: Vars = {}): string => {
    const text = lookup(active[area], key, vars) ?? lookup(english as Table, key, vars) ?? key
    return fill(locale === PSEUDO.code ? pseudo(text) : text, vars)
  }
}

/** Looks up a UI string; every visible string goes through here or an area's catalogue. */
export const t = catalogue<StringKey>('core', en)

export const currentLocale = () => locale

export function available(includePseudo = import.meta.env.DEV): Language[] {
  return includePseudo ? [...LANGUAGES, PSEUDO] : LANGUAGES
}

/** The saved choice, else the first of the browser's languages that we have, else English. */
export function preferredLocale(): string {
  const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY)
  const codes = [...LANGUAGES, PSEUDO].map((l) => l.code)
  if (saved && codes.includes(saved)) return saved
  for (const tag of typeof navigator === 'undefined' ? [] : (navigator.languages ?? [navigator.language])) {
    const base = tag.toLowerCase().split('-')[0]
    const hit = LANGUAGES.find((l) => l.code === tag.toLowerCase() || l.code === base)
    if (hit) return hit.code
  }
  return 'en'
}

/** Loads a language's files; call before the first render. */
export async function loadLocale(code: string): Promise<void> {
  const next: Record<string, Table> = {}
  if (code !== 'en' && code !== PSEUDO.code) {
    await Promise.all(
      Object.entries(loaders)
        .filter(([path]) => path.startsWith(`./locales/${code}/`))
        .map(async ([path, load]) => {
          next[path.slice(path.lastIndexOf('/') + 1, -'.json'.length)] = (await load()).default
        })
    )
  }
  locale = code
  active = next
  plurals = new Intl.PluralRules(code === PSEUDO.code ? 'en' : code)
  if (typeof document !== 'undefined') {
    document.documentElement.lang = code === PSEUDO.code ? 'en' : code
    document.documentElement.dir = directionOf(code)
  }
}

/** Saves the choice; the caller reloads the page so everything is drawn again in the new language. */
export function saveLocale(code: string) {
  localStorage.setItem(STORAGE_KEY, code)
}

export function formatNumber(n: number, options?: Intl.NumberFormatOptions) {
  return new Intl.NumberFormat(locale === PSEUDO.code ? 'en' : locale, options).format(n)
}

export function formatDate(d: Date | string, options?: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(locale === PSEUDO.code ? 'en' : locale, options).format(typeof d === 'string' ? new Date(d) : d)
}
