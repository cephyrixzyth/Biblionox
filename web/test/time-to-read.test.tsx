import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { AppContext } from '../src/context'
import { fitBooks, TimeToRead } from '../src/discover/TimeToRead'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const book = (id: string, secondsLeft: number, secondsForBook: number) => ({
  holdingId: `h-${id}`,
  workId: id,
  format: 'ebook',
  fraction: 1 - secondsLeft / secondsForBook,
  finished: false,
  secondsForBook,
  secondsLeft,
  finishInDays: null,
  basis: 'book' as const,
  work: { id, title: id, contributors: [] } as never
})
const books = [book('long', 30_000, 36_000), book('nearly', 600, 36_000), book('short', 1500, 3600)]

it('puts what can be finished first, then what gets furthest', () => {
  expect(fitBooks(books, 30).map((f) => [f.book.workId, f.finishes])).toEqual([['nearly', true], ['short', true], ['long', false]])
  expect(fitBooks(books, 15).map((f) => [f.book.workId, f.finishes, f.gain])).toEqual([
    ['nearly', true, 3],
    ['short', false, 25],
    ['long', false, 3]
  ])
})

it('changes what it offers with the time picked', async () => {
  render(
    <AppContext.Provider value={{ client: { timeToRead: async () => ({ books }), fileUrl: () => '' } } as never}>
      <TimeToRead title="Time to read" />
    </AppContext.Provider>
  )
  expect(await screen.findByRole('heading', { name: 'Time to read' })).toBeDefined()
  expect(screen.getAllByText(/Finish it/)).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '15 min' }))
  expect(screen.getAllByText(/Finish it/)).toHaveLength(1)
  expect(screen.getByRole('button', { name: '15 min' }).getAttribute('aria-pressed')).toBe('true')
})
