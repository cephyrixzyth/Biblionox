import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { es } from '../src/i18n/es.js'
import { inLanguage, jobName, jobNames, say } from '../src/i18n/index.js'
import { FORMATS } from '../src/model/index.js'

/** Every text handed to say() in the server's source, both sides of a condition included. */
function written(): Set<string> {
  const src = path.resolve(import.meta.dirname, '../src')
  const out = new Set<string>(['No answer within 20 seconds', ...FORMATS, ...jobNames()])
  const literal = `'(?:[^'\\\\\\n]|\\\\.)*'|"[^"\\n]*"`
  const call = new RegExp(`\\bsay\\((?:[\\w. =]+(?:'\\w+'|\\d+)? \\? )?(${literal})(?: : (${literal}))?`, 'g')
  for (const name of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.ts') || name.startsWith('i18n')) continue
    for (const m of readFileSync(path.join(src, name), 'utf8').matchAll(call)) for (const q of [m[1], m[2]]) if (q) out.add(q.slice(1, -1).replace(/\\'/g, "'"))
  }
  return out
}

describe('text the server writes', () => {
  it('has a Spanish version of every text, with the same parts, and nothing left over', () => {
    const all = written()
    expect(all.size).toBeGreaterThan(80)
    expect([...all].filter((t) => !(t in es))).toEqual([])
    expect(Object.keys(es).filter((t) => !all.has(t))).toEqual([])
    const parts = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort()
    for (const [from, to] of Object.entries(es)) expect(parts(to), from).toEqual(parts(from))
  })

  it('puts text into a language, parts included, and stays in English without one', () => {
    const text = say('{book} is now in {library} ({format}).', { book: say('{title} by {author}', { title: 'Dune', author: 'F. H.' }), library: 'Books', format: say('ebook') })
    expect(inLanguage(text)).toBe('Dune by F. H. is now in Books (ebook).')
    expect(inLanguage(text, 'es-MX')).toBe('Dune, de F. H. ya está en Books (libro electrónico).')
    expect(inLanguage(text, 'de')).toBe('Dune by F. H. is now in Books (ebook).')
    expect(inLanguage(['One: 1', say('{title}: {count} new', { title: '{odd}', count: 2 })], 'es')).toBe('One: 1\n{odd}: 2 nuevos')
    expect(inLanguage(jobName('library.scan'), 'es')).toBe('Escaneo de biblioteca')
    expect(jobName('plugin.thing')).toBe('plugin.thing')
  })
})
