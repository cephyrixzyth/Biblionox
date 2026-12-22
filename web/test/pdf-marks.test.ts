import { describe, expect, it } from 'vitest'
import { hitRects, hitStroke, inkKey, marksOnPage, mergeRects, pageFromLocator, simplify, strokePath, strokesOf } from '../src/readers/pdf-marks'

describe('PDF marks', () => {
  it('reads the page from a locator', () => {
    expect(pageFromLocator('page:12')).toBe(12)
    expect(pageFromLocator('epubcfi(/6/4)')).toBeNull()
    expect(pageFromLocator(null)).toBeNull()
    expect(inkKey('h1', 3)).toBe('ink:h1:3')
  })

  it('thins a pen line without moving its ends or its corners', () => {
    const line: number[] = []
    for (let i = 0; i <= 100; i++) line.push(i, 10 + (i % 2) * 0.05)
    expect(simplify(line)).toEqual([0, 10, 100, 10])
    const corner = [0, 0, 5, 0.01, 10, 0, 10, 5, 10, 10]
    expect(simplify(corner)).toEqual([0, 0, 10, 0, 10, 10])
    expect(simplify([1.234, 5.678])).toEqual([1.2, 5.7])
  })

  it('draws a dot for a tap and a curve for a line', () => {
    expect(strokePath([5, 6])).toBe('M5 6l0 0')
    expect(strokePath([0, 0, 10, 0])).toBe('M0 0L10 0')
    expect(strokePath([0, 0, 10, 0, 10, 10])).toBe('M0 0Q10 0 10 5L10 10')
    expect(strokePath([])).toBe('')
  })

  it('erases what the eraser touches and nothing else', () => {
    const stroke = { color: '#1f1f1f', width: 2, tool: 'pen' as const, points: [0, 0, 100, 0] }
    expect(hitStroke(stroke, 50, 4, 4)).toBe(true)
    expect(hitStroke(stroke, 50, 9, 4)).toBe(false)
    expect(hitStroke(stroke, 110, 0, 4)).toBe(false)
    expect(hitStroke({ ...stroke, points: [5, 5] }, 6, 6, 4)).toBe(true)
  })

  it('joins the boxes of a selection into one per line', () => {
    const merged = mergeRects([
      [40, 100, 30, 12],
      [40, 100, 30, 12],
      [72, 101, 50, 12],
      [40, 120, 20, 12],
      [0, 0, 0, 0]
    ])
    expect(merged).toEqual([
      [40, 100, 82, 13],
      [40, 120, 20, 12]
    ])
    expect(hitRects(merged, 100, 105)).toBe(true)
    expect(hitRects(merged, 100, 125)).toBe(false)
  })

  it("shows a page only its own copy's marks", () => {
    const base = { workId: 'w', text: null, note: null, color: null, createdAt: '', updatedAt: '' }
    const stroke = { color: '#1f1f1f', width: 2, tool: 'pen' as const, points: [0, 0, 1, 1] }
    const all = [
      { ...base, id: 'a', holdingId: 'h1', locator: 'page:2', kind: 'drawing' as const, data: { strokes: [stroke] } },
      { ...base, id: 'b', holdingId: 'h2', locator: 'page:2', kind: 'highlight' as const, data: { rects: [] } },
      { ...base, id: 'c', holdingId: null, locator: 'page:2', kind: 'note' as const },
      { ...base, id: 'd', holdingId: 'h1', locator: 'page:3', kind: 'note' as const }
    ]
    const marks = marksOnPage(all, 'h1', 2)
    expect(marks.map((a) => a.id)).toEqual(['a', 'c'])
    expect(strokesOf(marks)).toEqual([stroke])
  })
})
