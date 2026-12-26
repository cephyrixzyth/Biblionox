import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { esErrors } from '../src/i18n/es-errors.js'
import { errorInLanguage } from '../src/i18n/errors.js'
import { freshDatabase } from './helpers.js'

const sequelize = await freshDatabase()

/** Every string in the server's source, with the parts of a template numbered as the table numbers them. */
function sourceTexts(): Set<string> {
  const src = path.resolve(import.meta.dirname, '../src')
  const out = new Set<string>()
  for (const name of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.ts') || name.startsWith('i18n')) continue
    const visit = (n: ts.Node) => {
      if (ts.isStringLiteralLike(n)) out.add(n.text)
      if (ts.isTemplateExpression(n)) out.add(n.head.text + n.templateSpans.map((s, i) => `{${i + 1}}${s.literal.text}`).join(''))
      ts.forEachChild(n, visit)
    }
    visit(ts.createSourceFile(name, readFileSync(path.join(src, name), 'utf8'), ts.ScriptTarget.Latest))
  }
  return out
}

describe('error messages in Spanish', () => {
  it('has only messages the server still writes, with the same parts', () => {
    const texts = sourceTexts()
    expect(Object.keys(esErrors).filter((t) => !texts.has(t))).toEqual([])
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
