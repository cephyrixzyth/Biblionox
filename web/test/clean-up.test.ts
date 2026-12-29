import { expect, it } from 'vitest'
import { cleanUp, finderOf } from '../src/readers/cleanUp'
import { cleanLook } from '../src/readers/pageLook'
import { wordsOf } from '../src/readers/speedWords'

const page = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
const left = (doc: Document) => [...doc.querySelectorAll('p')].filter((p) => !p.hasAttribute('data-bnx-off')).map((p) => p.textContent)

it('hides the paragraphs with the words, and brings them back', () => {
  const doc = page(`<div><p>Read more at  <b>Example</b> Site!</p><p>The story.</p><p>Chapter 12 (sponsored)</p><p>${'long '.repeat(100)} example site</p></div>`)
  expect(cleanUp(doc, 'example site\nchapter * (sponsored)')).toBe(2)
  expect(left(doc)).toEqual(['The story.', expect.stringContaining('long')])
  // What isn't shown isn't read out word by word either.
  expect(wordsOf(doc)[0].text).toBe('The')
  cleanUp(doc, '')
  expect(left(doc)).toHaveLength(4)
})

it('takes the words as they are, and leaves out lines too short to mean anything', () => {
  expect(finderOf('a\n*\n  \n')).toBeNull()
  expect(finderOf('a.c')!('abc')).toBe(false)
  expect(finderOf('(a+)+$')!('(a+)+$')).toBe(true)
})

it('keeps the lines with the page settings, up to a limit', () => {
  expect(cleanLook({ hide: 'x'.repeat(5000) }).hide).toHaveLength(2000)
  expect(cleanLook({ hide: 4 }).hide).toBeUndefined()
})
