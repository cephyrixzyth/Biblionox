import type { NextFunction, Request, Response } from 'express'
import { esErrors } from './es-errors.js'

/**
 * Error messages in the language of the app that asked. Errors are thrown in English all over the
 * server, often from code that has no idea who is asking, so they are translated once, on the way
 * out, by looking up the finished text.
 */
interface Pattern {
  test: RegExp
  to: string
}
interface Table {
  exact: Map<string, string>
  /** Messages with parts that vary, the most specific first. */
  patterns: Pattern[]
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function table(entries: Record<string, string>): Table {
  const exact = new Map<string, string>()
  const patterns: { from: string; pattern: Pattern }[] = []
  for (const [from, to] of Object.entries(entries)) {
    if (/\{\d\}/.test(from)) patterns.push({ from, pattern: { test: new RegExp(`^${from.split(/\{\d\}/).map(escape).join('([\\s\\S]*?)')}$`), to } })
    else exact.set(from, to)
  }
  const fixed = (s: string) => s.replace(/\{\d\}/g, '').length
  return { exact, patterns: patterns.sort((a, b) => fixed(b.from) - fixed(a.from)).map((p) => p.pattern) }
}

const TABLES: Record<string, Table> = { es: table(esErrors) }

/** An error message in a language such as "es" or "es-MX"; as it was when there is no translation. */
export function errorInLanguage(message: string, locale?: string | null): string {
  const t = TABLES[locale?.split('-')[0].toLowerCase() ?? '']
  if (!t) return message
  const exact = t.exact.get(message)
  if (exact) return exact
  // Anything this long carries some other program's output, and isn't worth matching.
  if (message.length > 2000) return message
  for (const p of t.patterns) {
    const m = p.test.exec(message)
    if (m) return p.to.replace(/\{(\d)\}/g, (_, n: string) => m[Number(n)] ?? '')
  }
  return message
}

/** The language a request asks for first. Biblionox's own apps send the one they are showing. */
export function requestLocale(req: Request): string | null {
  const first = req.headers['accept-language']?.split(',')[0].split(';')[0].trim()
  return first && /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(first) ? first : null
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** An object with its `error`, if that is a message, in the language. */
function withError<T>(value: T, locale: string): T {
  return isObject(value) && typeof value.error === 'string' ? { ...value, error: errorInLanguage(value.error, locale) } : value
}

/** The errors of an answer in the language: its own (a failed request, a failed job), and those of the lists in it (jobs, downloads, episodes). */
export function answerInLanguage(body: unknown, locale: string): unknown {
  if (Array.isArray(body)) return body.map((v) => withError(v, locale))
  if (!isObject(body)) return body
  const lists = Object.entries(body).filter((e): e is [string, unknown[]] => Array.isArray(e[1]) && e[1].some((v) => isObject(v) && typeof v.error === 'string'))
  return { ...withError(body, locale), ...Object.fromEntries(lists.map(([key, list]) => [key, list.map((v) => withError(v, locale))])) }
}

/** Puts the errors in an answer into the language the request asked for. */
export function translateErrors(req: Request, res: Response, next: NextFunction) {
  const locale = requestLocale(req)
  if (!locale || !(locale.split('-')[0].toLowerCase() in TABLES)) return next()
  const json = res.json.bind(res)
  res.json = (body?: unknown) => json(answerInLanguage(body, locale))
  next()
}
