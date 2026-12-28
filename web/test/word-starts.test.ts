import { expect, it } from 'vitest'
import { startLength, wordStarts } from '../src/readers/wordStarts'

it('takes about the first half of a word, more of short ones', () => {
  expect([1, 2, 3, 4, 6, 9, 14].map(startLength)).toEqual([1, 1, 2, 2, 3, 4, 6])
})

it('splits words into starts and rests without touching the page', () => {
  const doc = new DOMParser().parseFromString('<body><p>Reading <b>slowly</b> 42</p><pre>code</pre></body>', 'text/html')
  const before = doc.body.innerHTML
  const { starts, rests } = wordStarts(doc)
  const text = (r: { startContainer: Node; startOffset: number; endOffset: number }) => r.startContainer.nodeValue!.slice(r.startOffset, r.endOffset)
  expect(starts.map(text)).toEqual(['Rea', 'slo'])
  expect(rests.map(text)).toEqual(['ding', 'wly'])
  expect(doc.body.innerHTML).toBe(before)
})
