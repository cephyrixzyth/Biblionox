import type { Request } from 'express'
import { esAbout } from './es-about.js'
import { requestLocale } from './errors.js'

const TABLES: Record<string, Record<string, string>> = { es: esAbout }

/**
 * An answer with what plugins and library types say about themselves (descriptions, the names of
 * their settings) in the language the request asks for. Only for answers that describe them: it
 * looks at every text inside.
 */
export function aboutInLanguage<T>(req: Request, answer: T): T {
  const table = TABLES[requestLocale(req)?.split('-')[0].toLowerCase() ?? '']
  if (!table) return answer
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' && Object.hasOwn(table, v) ? table[v] : walk(v)))
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value
    // Only the texts meant for reading; a setting's saved value is left as it is.
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, (k === 'title' || k === 'description') && typeof v === 'string' && Object.hasOwn(table, v) ? table[v] : walk(v)]))
  }
  return walk(answer) as T
}
