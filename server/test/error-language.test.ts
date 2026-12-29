import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { esErrors } from '../src/i18n/es-errors.js'
import { answerInLanguage, errorInLanguage } from '../src/i18n/errors.js'
import { freshDatabase } from './helpers.js'

const sequelize = await freshDatabase()

/** Folders whose errors go to other programs, to a device or to the log, never to a person's screen. */
const NOT_SHOWN = /^(i18n|plugins|cli|outside|db|importers|sync\/(kobo|koreader-api)|noctiflux\/(client|flows|forge))/

/**
 * Every string in the server's source, with the parts of a template numbered as the table numbers
 * them, and among those the errors a person can see: `new Error('…')` and `{ error: '…' }` written
 * as a sentence. An error about a field of the API starts with the field's name and stays English.
 */
function sourceTexts(): { all: Set<string>; shown: Set<string> } {
  const src = path.resolve(import.meta.dirname, '../src')
  const all = new Set<string>()
  const shown = new Set<string>()
  const textsOf = (n: ts.Node): string[] => {
    if (ts.isStringLiteralLike(n)) return [n.text]
    if (ts.isTemplateExpression(n)) return [n.head.text + n.templateSpans.map((s, i) => `{${i + 1}}${s.literal.text}`).join('')]
    return ts.isConditionalExpression(n) ? [...textsOf(n.whenTrue), ...textsOf(n.whenFalse)] : []
  }
  for (const name of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    const file = name.replaceAll('\\', '/')
    if (!file.endsWith('.ts') || file.startsWith('i18n')) continue
    const visit = (n: ts.Node) => {
      if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) all.add(textsOf(n)[0])
      const error =
        ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === 'error' ? n.initializer
        : ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text.endsWith('Error') ? n.arguments?.[0]
        : undefined
      if (error && !NOT_SHOWN.test(file)) for (const t of textsOf(error)) if (/^[A-Z][a-z]/.test(t)) shown.add(t)
      ts.forEachChild(n, visit)
    }
    visit(ts.createSourceFile(name, readFileSync(path.join(src, name), 'utf8'), ts.ScriptTarget.Latest))
  }
  return { all, shown }
}

describe('error messages in Spanish', () => {
  it('has every message a person can see, with the same parts, and nothing left over', () => {
    const { all, shown } = sourceTexts()
    expect(Object.keys(esErrors).filter((t) => !all.has(t))).toEqual([])
    expect(shown.size).toBeGreaterThan(300)
    // A new error needs its Spanish in src/i18n/es-errors.ts.
    expect([...shown].filter((t) => !(t in esErrors))).toEqual([])
    const parts = (s: string) => (s.match(/\{\d\}/g) ?? []).sort()
    for (const [from, to] of Object.entries(esErrors)) expect(parts(to), from).toEqual(parts(from))
  })

  it('fills in the parts, and prefers the closest message', () => {
    expect(errorInLanguage('Book not found', 'es-MX')).toBe('No se encontró el libro')
    expect(errorInLanguage("Can't read /books/a.m4b: no such file", 'es')).toBe('No se puede leer /books/a.m4b: no such file')
    expect(errorInLanguage('Too many tries. Wait 12 minutes and try again.', 'es')).toBe('Demasiados intentos. Espera 12 minutos y vuelve a probar.')
    expect(errorInLanguage('The feed is gone (410)', 'es')).toBe('El canal ya no existe (410)')
    expect(errorInLanguage('Something no one wrote', 'es')).toBe('Something no one wrote')
    expect(errorInLanguage('Book not found', 'fr')).toBe('Book not found')
    expect(errorInLanguage('Book not found', null)).toBe('Book not found')
  })
})

describe('the language of an answer', () => {
  it('covers failed items in a list, and leaves everything else alone', () => {
    const at = new Date()
    expect(answerInLanguage({ at, jobs: [{ id: 1, error: 'Book not found' }, { id: 2, error: null }], tags: ['Book not found'] }, 'es')).toEqual({
      at,
      jobs: [{ id: 1, error: 'No se encontró el libro' }, { id: 2, error: null }],
      tags: ['Book not found']
    })
    expect(answerInLanguage([{ error: 'Book not found' }], 'es')).toEqual([{ error: 'No se encontró el libro' }])
    expect(answerInLanguage('Book not found', 'es')).toBe('Book not found')
  })

  it('follows Accept-Language', async () => {
    const app = createApp(sequelize)
    const ask = (language?: string) => {
      const r = request(app).post('/api/v2/login/two-factor').send({ ticket: 'old', code: '1' })
      return language ? r.set('Accept-Language', language) : r
    }
    const es = await ask('es-ES,es;q=0.9,en;q=0.8')
    expect(es.status).toBe(401)
    expect(es.body).toEqual({ error: 'Se tardó demasiado. Vuelve a entrar.', code: 'expired' })
    expect((await ask('en')).body.error).toBe('That took too long. Sign in again.')
    expect((await ask()).body.error).toBe('That took too long. Sign in again.')
    // A body that isn't JSON is answered by the app's last stop.
    const broken = await request(app).post('/api/v2/login').set('Accept-Language', 'es').set('Content-Type', 'application/json').send('{')
    expect(broken.status).toBe(400)
    expect(broken.body.error).toBe('El cuerpo de la petición no es JSON válido')
  })
})
