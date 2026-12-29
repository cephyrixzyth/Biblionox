import { expect, it } from 'vitest'
import { flowPage, type PdfRun } from '../src/readers/flowText'

const run = (str: string, x: number, y: number, size = 10): PdfRun => ({ str, transform: [size, 0, 0, size, x, y], width: str.length * size * 0.5, height: size })
const text = (runs: PdfRun[]) => flowPage(runs).map((b) => (b.heading ? `# ${b.text}` : b.text))

it('joins lines into paragraphs by their indents, and makes cut words whole', () => {
  expect(
    text([
      run('Harbour', 50, 700, 18),
      run('The boats came in before the light-', 60, 660),
      run('house was lit, and nobody spoke of', 50, 648),
      run('it.', 50, 636),
      run('In the morning there were seven of', 60, 624),
      run('them in a row.', 50, 612),
      run('12', 140, 40)
    ])
  ).toEqual(['# Harbour', 'The boats came in before the lighthouse was lit, and nobody spoke of it.', 'In the morning there were seven of them in a row.'])
})
it('starts a paragraph after a gap, and puts runs of one line together', () => {
  expect(text([run('One', 50, 700), run('two', 72, 700), run('3', 88, 704, 6), run('and so on to the edge', 50, 688), run('and further to the edge', 50, 676), run('A new thought here', 50, 650)])).toEqual(['One two3 and so on to the edge and further to the edge', 'A new thought here'])
})
it('carries a sentence into the next column', () => {
  expect(text([run('The left column ends in the', 50, 700), run('middle of a sentence that', 50, 688), run('goes on in the right one.', 300, 700), run('And then it stops there.', 300, 688)])).toEqual(['The left column ends in the middle of a sentence that goes on in the right one. And then it stops there.'])
})
it('has nothing for a page without words', () => {
  expect(flowPage([])).toEqual([])
})
