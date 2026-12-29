import { describe, expect, it } from 'vitest'
import { findPanels, panelView } from '../src/readers/comic-panels'

type Rect = [x: number, y: number, w: number, h: number]

/** A page of plain colour with darker blocks for panels. */
function page(width: number, height: number, panels: Rect[], { paper = 255, ink = 90 } = {}) {
  const data = new Uint8ClampedArray(width * height * 4).fill(paper)
  for (const [x, y, w, h] of panels)
    for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) data.set([ink, ink, ink, 255], (r * width + c) * 4)
  return data
}
const at = (found: ReturnType<typeof findPanels>, w: number, h: number) => found.map((b) => [Math.round(b.x * w), Math.round(b.y * h), Math.round(b.width * w), Math.round(b.height * h)])

const GRID: Rect[] = [
  [10, 10, 130, 130],
  [160, 10, 130, 130],
  [10, 160, 280, 230]
]

describe('finding panels', () => {
  it('reads rows from the top, each from the left', () => {
    expect(at(findPanels(page(300, 400, GRID), 300, 400, false), 300, 400)).toEqual(GRID)
  })

  it('reads each row from the right in a right-to-left book', () => {
    expect(at(findPanels(page(300, 400, GRID), 300, 400, true), 300, 400)).toEqual([GRID[1], GRID[0], GRID[2]])
  })

  it('works on black paper', () => {
    expect(findPanels(page(300, 400, GRID, { paper: 0, ink: 180 }), 300, 400, false)).toHaveLength(3)
  })

  it('follows a tall panel beside two stacked ones', () => {
    const tall: Rect[] = [
      [10, 10, 130, 380],
      [160, 10, 130, 180],
      [160, 210, 130, 180]
    ]
    expect(at(findPanels(page(300, 400, tall), 300, 400, false), 300, 400)).toEqual(tall)
  })

  it('keeps a framed panel together, however empty it is inside', () => {
    const frames = GRID.flatMap(([x, y, w, h]): Rect[] => [
      [x, y, w, 1],
      [x, y + h - 1, w, 1],
      [x, y, 1, h],
      [x + w - 1, y, 1, h]
    ])
    expect(at(findPanels(page(300, 400, [...frames, [60, 260, 20, 40]]), 300, 400, false), 300, 400)).toEqual(GRID)
  })

  it('reads a double page one page at a time', () => {
    const left: Rect[] = [[10, 10, 270, 180], [10, 210, 270, 180]]
    const right: Rect[] = [[320, 10, 270, 180], [320, 210, 270, 180]]
    const data = page(600, 400, [...left, ...right])
    expect(at(findPanels(data, 600, 400, false), 600, 400)).toEqual([...left, ...right])
    expect(at(findPanels(data, 600, 400, true), 600, 400)).toEqual([...right, ...left])
  })

  it('shrugs off dust in a gutter', () => {
    const data = page(300, 400, GRID)
    data.set([0, 0, 0, 255], (150 * 300 + 100) * 4)
    expect(findPanels(data, 300, 400, false)).toHaveLength(3)
  })

  it('shows a page whole when it has one picture, none, or too many pieces', () => {
    expect(findPanels(page(300, 400, []), 300, 400, false)).toEqual([])
    expect(findPanels(page(300, 400, [[0, 0, 300, 400]]), 300, 400, false)).toEqual([])
    expect(findPanels(page(300, 400, [[10, 10, 280, 380]]), 300, 400, false)).toEqual([])
    const many = Array.from({ length: 20 }, (_, i): Rect => [10 + (i % 4) * 72, 10 + Math.floor(i / 4) * 78, 62, 68])
    expect(findPanels(page(300, 400, many), 300, 400, false)).toEqual([])
  })

  it('shows a page whole rather than pass over part of the drawing', () => {
    const specks = Array.from({ length: 12 }, (_, i): Rect => [12 + i * 23, 330, 14, 50])
    expect(findPanels(page(300, 400, [[10, 10, 130, 60], [160, 10, 130, 60], ...specks]), 300, 400, false)).toEqual([])
  })
})

describe('showing one panel', () => {
  it('centres the panel and fills the screen with it', () => {
    const v = panelView({ x: 0, y: 0, width: 0.5, height: 0.5 }, { width: 1000, height: 1000 }, { width: 500, height: 500 })
    expect(v.width).toBeCloseTo(960)
    expect(v.x + v.width * 0.25).toBeCloseTo(250)
    expect(v.y + v.height * 0.25).toBeCloseTo(250)
  })

  it('does not blow a tiny panel up without end', () => {
    expect(panelView({ x: 0, y: 0, width: 0.05, height: 0.05 }, { width: 1000, height: 1000 }, { width: 500, height: 500 }).width).toBeCloseTo(2500)
  })
})
