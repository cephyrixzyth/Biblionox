import { expect, it } from 'vitest'
import { paragraphsIn } from '../src/readers/PageTranslation'

const page = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')

it('takes the paragraphs a page touches, whole and once each', () => {
  const doc = page('<h1>One</h1><p id="a">First <b>bold</b> words.</p><blockquote><p id="b">Quoted.</p></blockquote><p id="c">Next page.</p>')
  const range = doc.createRange()
  range.setStart(doc.querySelector('b')!.firstChild!, 1)
  range.setEnd(doc.getElementById('c')!.firstChild!, 0)
  expect(paragraphsIn(range)).toEqual(['First bold words.', 'Quoted.'])
  range.setEnd(doc.getElementById('c')!.firstChild!, 2)
  expect(paragraphsIn(range)).toEqual(['First bold words.', 'Quoted.', 'Next page.'])
})

it('leaves out the small readings, and works inside a single line', () => {
  const doc = page('<p><ruby>猫<rt>ねこ</rt></ruby>です</p>')
  const range = doc.createRange()
  range.selectNodeContents(doc.body)
  expect(paragraphsIn(range)).toEqual(['猫です'])
  range.selectNodeContents(doc.querySelector('p')!.lastChild!)
  expect(paragraphsIn(range)).toEqual(['猫です'])
})
