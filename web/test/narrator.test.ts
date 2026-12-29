import { expect, it } from 'vitest'
import { clock, inBook, spokenIn } from '../src/readers/narrator'

it('reads the times narration files write', () => {
  expect([clock('1:02.5'), clock('62.5s'), clock('1.5min'), clock('250ms'), clock('0:01:02'), clock('7'), clock(null), clock('soon')]).toEqual([62.5, 62.5, 90, 0.25, 62, 7, null, null])
})
it('finds files beside the narration file', () => {
  expect(inBook('../text/p%201.xhtml#w1', 'OEBPS/smil/one.smil')).toBe('OEBPS/text/p 1.xhtml#w1')
  expect(inBook('a.mp3', 'book one/one.smil')).toBe('book one/a.mp3')
})
it('lists what is said, in order, leaving out words without sound', () => {
  const xml = `<smil xmlns="http://www.w3.org/ns/SMIL"><body><seq><par><text src="p.xhtml#a"/><audio src="v.mp3" clipBegin="0:01" clipEnd="0:02.5"/></par><par><text src="p.xhtml#b"/></par><par><text src="p.xhtml#c"/><audio src="v.mp3"/></par></seq></body></smil>`
  expect(spokenIn(xml, 'one.smil')).toEqual([
    { text: 'p.xhtml#a', src: 'v.mp3', begin: 1, end: 2.5 },
    { text: 'p.xhtml#c', src: 'v.mp3', begin: 0, end: Infinity }
  ])
})
