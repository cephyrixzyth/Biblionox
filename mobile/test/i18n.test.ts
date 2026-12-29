import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import en from '../src/i18n/en.json'
import es from '../src/i18n/es.json'
import { pickLocale, setLocale, t } from '../src/i18n'

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

afterEach(() => setLocale('en'))

test('Spanish has every English key with the same placeholders', () => {
  for (const [key, text] of Object.entries(en)) {
    expect([key, key in es]).toEqual([key, true])
    expect([key, placeholders((es as Record<string, string>)[key])]).toEqual([key, placeholders(text)])
  }
})

// A key written twice shows its last text in both places.
test('no key is there twice', () => {
  for (const tag of ['en', 'es']) {
    const keys = [...readFileSync(join(__dirname, `../src/i18n/${tag}.json`), 'utf8').matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(300)
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([])
  }
})

test('follows the device language and picks plural forms', () => {
  expect(pickLocale('es-MX')).toBe('es')
  expect(pickLocale('fr-FR')).toBe('en')
  expect(t('library.count', { count: 1 })).toBe('1 book')
  setLocale('es-ES')
  expect(t('library.count', { count: 1 })).toBe('1 libro')
  expect(t('library.count', { count: 3 })).toBe('3 libros')
  expect(t('tabs.home')).toBe('Inicio')
})

// Hermes, the engine in the Android app, has no Intl.PluralRules; a call to it while the first
// screen loads closes the app.
test('loads and counts without Intl.PluralRules, as on Android', () => {
  const intl = Intl as { PluralRules?: unknown }
  const rules = intl.PluralRules
  intl.PluralRules = undefined
  try {
    jest.isolateModules(() => {
      const i18n = require('../src/i18n') as typeof import('../src/i18n')
      const files = require('../src/i18n/en.json') as Record<string, string>
      const key = Object.keys(files).find((k) => k.endsWith('_one'))!
      const base = key.replace(/_one$/, '') as Parameters<typeof i18n.t>[0]
      for (const tag of ['en', 'es']) {
        i18n.setLocale(tag)
        expect(i18n.t(base, { count: 1 })).not.toBe(i18n.t(base, { count: 2 }).replace('2', '1'))
      }
    })
  } finally {
    intl.PluralRules = rules
  }
})
