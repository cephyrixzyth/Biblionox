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

test('follows the device language and picks plural forms', () => {
  expect(pickLocale('es-MX')).toBe('es')
  expect(pickLocale('fr-FR')).toBe('en')
  expect(t('library.count', { count: 1 })).toBe('1 book')
  setLocale('es-ES')
  expect(t('library.count', { count: 1 })).toBe('1 libro')
  expect(t('library.count', { count: 3 })).toBe('3 libros')
  expect(t('tabs.home')).toBe('Inicio')
})
