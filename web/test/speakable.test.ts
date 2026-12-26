import { speakable } from '@biblionox/api-client'
import { describe, expect, it } from 'vitest'
import { walkSpoken } from '../src/readers/readaloud'

describe('text as a voice is given it', () => {
  it('drops reference markers but keeps years and powers', () => {
    expect(speakable('The tide turned [3] twice [4–6] in [1984].', 'en')).toBe('The tide turned twice in [1984].')
    expect(speakable('It was noted.¹² Then forgotten* and gone†.', 'en')).toBe('It was noted. Then forgotten and gone.')
    expect(speakable('A room of 20 m² or 3 cm².', 'en')).toBe('A room of 20 m² or 3 cm².')
  })

  it('says addresses and common signs in the book’s language', () => {
    expect(speakable('See https://www.example.org/a/b?c=1. Or www.example.net, today.', 'en')).toBe('See example.org. Or example.net, today.')
    expect(speakable('Write to ada.lane@example.org now', 'en')).toBe('Write to ada dot lane at example dot org now')
    expect(speakable('Salt & sand, § 4, entry #7, R&D', 'en')).toBe('Salt and sand, section 4, entry number 7, R&D')
    expect(speakable('Sal & arena', 'es-ES')).toBe('Sal y arena')
    // A language with no words here keeps its signs.
    expect(speakable('Zout & zand [2]', 'nl')).toBe('Zout & zand')
  })

  it('drops scene breaks and leftover emphasis signs', () => {
    expect(speakable('One.\n* * *\nTwo, *really* __two__.\n---', 'en')).toBe('One.\nTwo, really two.')
    expect(speakable('***', 'en')).toBe('')
  })
})

describe('reading a page aloud', () => {
  const page = '<p>The harbor<a epub:type="noteref"><sup>1</sup></a> slept.<span class="pagenum">12</span></p><table><tr><td>9</td></tr></table><p>Then dawn.</p>'
  const split = (seen: string[]) => (strings: string[]): [string, Range][] => {
    seen.push(strings.join(''))
    return []
  }

  it('leaves out note numbers, page numbers and tables', () => {
    document.body.innerHTML = page
    const fromRange: string[] = []
    const range = document.createRange()
    range.selectNodeContents(document.body)
    Array.from(walkSpoken(range, split(fromRange)))
    expect(fromRange[0]).toBe('The harbor slept.Then dawn.')

    const copy = range.cloneContents()
    Array.from(walkSpoken(copy, split([])))
    expect(copy.textContent).toBe('The harbor slept.Then dawn.')
    // The book on screen keeps everything.
    expect(document.body.textContent).toContain('12')
  })
})
