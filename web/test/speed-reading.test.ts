import { expect, it } from 'vitest'
import { holdFor, pivotOf, wordAt, wordsOf } from '../src/readers/speedWords'

const page = (html: string) => new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html')

it('takes the words of a chapter in order, whole across markup and apart across paragraphs', () => {
  const words = wordsOf(page('<h1>One</h1><p>A <i>whis</i>per, she said.</p><p>Then</p><script>no()</script>'))
  expect(words.map((w) => w.text)).toEqual(['One', 'A', 'whisper,', 'she', 'said.', 'Then'])
  expect(words[2].range().toString()).toBe('whisper,')
})

it('leaves out note numbers', () => {
  expect(wordsOf(page('<p>Sea<sup><a href="#n">3</a></sup> air</p>')).map((w) => w.text)).toEqual(['Sea', 'air'])
})

it('starts at the word where the page starts', () => {
  const doc = page('<p>one two</p><p>three four</p>')
  const words = wordsOf(doc)
  const at = doc.createRange()
  at.setStart(doc.querySelectorAll('p')[1].firstChild!, 0)
  expect(words[wordAt(words, at)].text).toBe('three')
})

it('holds longer on long words and at the end of a sentence', () => {
  expect(holdFor('cat', 300)).toBe(200)
  expect(holdFor('cat,', 300)).toBeGreaterThan(200)
  expect(holdFor('cat.', 300)).toBeGreaterThan(holdFor('cat,', 300))
  expect(holdFor('extraordinarily', 300)).toBeGreaterThan(200)
})

it('marks the letter the eye rests on, a little left of the middle', () => {
  expect([pivotOf('a'), pivotOf('cat'), pivotOf('reading'), pivotOf('extraordinarily')]).toEqual([0, 1, 2, 4])
})
