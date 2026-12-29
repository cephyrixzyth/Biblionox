import { expect, it } from 'vitest'
import { wordsOf } from '../src/readers/hardWords'

it('leaves out names, short words and links, and does not touch the page', () => {
  const doc = new DOMParser().parseFromString('<body><p>Lanterns lit Marlowe. The lanterns <i>glimmered</i>, he said.</p><p><a href="#">footnote</a></p></body>', 'text/html')
  const before = doc.body.innerHTML
  const words = (lang: string) => wordsOf(doc, lang).map((f) => f.word)
  expect(words('en')).toEqual(['lanterns', 'lanterns', 'glimmered', 'said'])
  expect(words('de')).toContain('marlowe')
  const [first] = wordsOf(doc, 'en')
  expect(first.node.nodeValue!.slice(first.from, first.to)).toBe('Lanterns')
  expect(doc.body.innerHTML).toBe(before)
})
