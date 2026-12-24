import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { a } from '../src/acquire/strings'
import { directionOf, formatNumber, loadLocale, preferredLocale, pseudo, t } from '../src/i18n'
import { actionFor, comboOf, DEFAULT_KEYS, keyLabel } from '../src/lib/prefs'
import { cleanHtml, htmlText } from '../src/lib/sanitize'
import { segmentsOf } from '../src/readers/readaloud'
import { s } from '../src/tools/strings'

const root = path.join(__dirname, '../src/i18n/locales')
const read = (lang: string, area: string) => JSON.parse(readFileSync(path.join(root, lang, `${area}.json`), 'utf8')) as Record<string, string>
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
const PLURAL = /_(zero|one|two|few|many|other)$/

afterEach(() => loadLocale('en'))

describe('language files', () => {
  const languages = readdirSync(root).filter((d) => d !== 'en')
  const areas = readdirSync(path.join(root, 'en')).map((f) => f.replace(/\.json$/, ''))

  for (const lang of languages) {
    it(`${lang} uses the same keys and placeholders as English`, () => {
      for (const area of areas) {
        const en = read('en', area)
        let other: Record<string, string>
        try {
          other = read(lang, area)
        } catch {
          continue
        }
        for (const [key, text] of Object.entries(other)) {
          const base = key.replace(PLURAL, '')
          expect(base in en || key in en, `${lang}/${area}: unknown key ${key}`).toBe(true)
          const source = en[key] ?? en[base]
          // A plural form may leave the count out ("Every page"), but may not bring in a new placeholder.
          for (const p of placeholders(text)) expect(placeholders(source), `${lang}/${area}: ${key} has {${p}}`).toContain(p)
          if (!PLURAL.test(key)) expect(placeholders(text), `${lang}/${area}: ${key}`).toEqual(placeholders(source))
        }
      }
    })
  }

  it('has every text in Spanish', () => {
    for (const area of areas) {
      const es = read('es', area)
      expect(Object.keys(read('en', area)).filter((key) => !(key in es)), area).toEqual([])
    }
  })

  it('names every type of library', () => {
    const types = [...readFileSync(path.join(__dirname, '../../server/src/model/types.ts'), 'utf8').matchAll(/LIBRARY_TYPES = \[([^\]]+)\]/g)][0][1].match(/\w+/g)!
    for (const type of types) expect(read('en', 'core'), type).toHaveProperty([`libtype.${type}`])
  })
})

describe('interface text', () => {
  it('picks plural forms by count and writes counts the local way', async () => {
    expect(t('library.count', { count: 1 })).toBe('1 book')
    expect(t('library.count', { count: 1234 })).toBe('1,234 books')
    expect(s('physical.copies', { count: 1 })).toBe('1 copy')
    await loadLocale('es')
    expect(t('library.count', { count: 1 })).toBe('1 libro')
    expect(t('library.count', { count: 1234 })).toBe('1234 libros')
    expect(t('library.count', { count: 12345 })).toBe('12.345 libros')
    expect(a('search.grab')).toBe('Descargar')
    expect(document.documentElement.lang).toBe('es')
  })

  it('falls back to English for a missing key, and marks text in the pseudo language', async () => {
    await loadLocale('qps')
    expect(t('nav.home')).toMatch(/^\[Hömé~+\]$/)
    expect(pseudo('Read {count} now')).toBe('[Réád {count} ñöw~~~~~~]')
  })

  it('reads right-to-left languages right to left', () => {
    expect(directionOf('ar')).toBe('rtl')
    expect(directionOf('he-IL')).toBe('rtl')
    expect(directionOf('es')).toBe('ltr')
  })

  it('follows the browser until a language is chosen', () => {
    localStorage.removeItem('biblionox.locale')
    Object.defineProperty(navigator, 'languages', { value: ['es-MX', 'en'], configurable: true })
    expect(preferredLocale()).toBe('es')
    localStorage.setItem('biblionox.locale', 'en')
    expect(preferredLocale()).toBe('en')
    expect(formatNumber(2.5)).toBe('2.5')
  })
})

describe('reader keys', () => {
  const press = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)
  it('writes and matches key presses', () => {
    expect(comboOf(press({ key: 'ArrowRight' }))).toBe('ArrowRight')
    expect(comboOf(press({ key: 'H', shiftKey: true }))).toBe('h')
    expect(comboOf(press({ key: ' ', shiftKey: true }))).toBe('Shift+ ')
    expect(comboOf(press({ key: 'k', ctrlKey: true }))).toBe('Control+k')
    expect(actionFor(press({ key: 'PageDown' }), DEFAULT_KEYS)).toBe('next')
    expect(actionFor(press({ key: 'd' }), DEFAULT_KEYS)).toBe('define')
    expect(actionFor(press({ key: 'j' }), { ...DEFAULT_KEYS, next: ['j'] })).toBe('next')
    expect(keyLabel('Shift+ ')).toBe('Shift + Space')
  })
})

describe('dictionary markup', () => {
  it('keeps simple markup and drops scripts, links and attributes', () => {
    expect(cleanHtml('<p onclick="x()">A <b>case</b> for <a href="javascript:alert(1)">light</a><script>bad()</script><img src=x onerror=y></p>')).toBe('<p>A <b>case</b> for light</p>')
    expect(htmlText('<ol><li>One</li><li>Two <i>more</i></li></ol>')).toBe('One\nTwo more')
  })
})

describe('read aloud', () => {
  it('splits a block of SSML into sentences at its marks', () => {
    const ssml = '<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en"><mark name="0"/>It was a quiet <emphasis>morning</emphasis>. <mark name="1"/>The harbor<break/>slept!</speak>'
    expect(segmentsOf(ssml)).toEqual({
      lang: 'en',
      segments: [
        { mark: '0', text: 'It was a quiet morning.' },
        { mark: '1', text: 'The harbor slept!' }
      ]
    })
  })
})
