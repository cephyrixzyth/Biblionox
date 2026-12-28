import { expect, it } from 'vitest'
import { cleanAnnotationData } from '../src/library/annotation-data.js'

it('keeps how a highlight is drawn, with or without its place on a page', () => {
  expect(cleanAnnotationData('highlight', { style: 'underline' })).toBe('{"style":"underline"}')
  expect(JSON.parse(cleanAnnotationData('highlight', { style: 'squiggly', rects: [[1, 2, 3, 4]] })!)).toEqual({ style: 'squiggly', rects: [[1, 2, 3, 4]] })
})

it('stores nothing for the plain style, and turns away one it does not know', () => {
  expect(cleanAnnotationData('highlight', { style: 'highlight' })).toBeNull()
  expect(() => cleanAnnotationData('highlight', { style: 'blink' })).toThrow('style')
  expect(() => cleanAnnotationData('highlight', {})).toThrow('rects')
})
