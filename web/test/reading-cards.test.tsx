import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { AppContext } from '../src/context'
import { GoalWall, SeriesGaps, YourWeek } from '../src/discover/ReadingCards'

afterEach(cleanup)

const work = (id: string) => ({ id, title: `Book ${id}`, contributors: [] })
const show = (card: React.ReactNode, client: object) => render(<AppContext.Provider value={{ client: { fileUrl: () => '', ...client } } as never}>{card}</AppContext.Provider>)

it('draws a place for each book left of the goal', async () => {
  const { container } = show(<GoalWall title="Your year" />, { goalCard: async () => ({ goal: { year: 2026, target: 5, progress: 2, pace: 4, workIds: ['b', 'a'] }, works: [work('a'), work('b')] }) })
  expect(await screen.findByText('2 of 5 books in 2026')).toBeDefined()
  expect(screen.getByText('4 by New Year at this pace')).toBeDefined()
  expect(screen.getAllByRole('link').map((a) => a.getAttribute('aria-label'))).toEqual(['Book a', 'Book b'])
  expect(container.querySelectorAll('.goal-empty')).toHaveLength(3)
})

it('says when the goal is reached, and draws nothing without one', async () => {
  const { container } = show(<GoalWall title="Your year" />, { goalCard: async () => ({ goal: { year: 2026, target: 1, progress: 2, pace: 4, workIds: ['a', 'a'] }, works: [work('a')] }) })
  expect(await screen.findByText(/You reached your goal of 1/)).toBeDefined()
  expect(container.querySelectorAll('.goal-empty')).toHaveLength(0)
  cleanup()
  const none = show(<GoalWall title="Your year" />, { goalCard: async () => ({ goal: null, works: [] }) })
  await Promise.resolve()
  expect(none.container.innerHTML).toBe('')
})

it('tells each day of the week to screen readers', async () => {
  const days = ['2026-06-26', '2026-06-27', '2026-06-28', '2026-06-29', '2026-06-30', '2026-07-01', '2026-07-02'].map((date, i) => ({ date, seconds: i === 6 ? 1800 : 0, workIds: i === 6 ? ['a'] : [] }))
  show(<YourWeek title="Your week" />, { weekCard: async () => ({ seconds: 1800, lastWeek: 600, days, works: [work('a')] }) })
  expect(await screen.findByText('20 min more than the week before')).toBeDefined()
  const items = screen.getAllByRole('listitem')
  expect(items).toHaveLength(7)
  expect(within(items[6]).getByText('Thursday: 30 min, Book a')).toBeDefined()
  expect(within(items[0]).getByText('Friday: nothing read')).toBeDefined()
})

it('puts the missing numbers in their places', async () => {
  const { container } = show(<SeriesGaps title="Missing" />, { seriesGapsCard: async () => ({ series: [{ id: 's', name: 'The Shore', gaps: [2, 3], places: [{ workId: 'a' }, { missing: 2 }, { missing: 3 }, { workId: 'b' }] }], works: [work('a'), work('b')] }) })
  expect(await screen.findByText('Missing: 2, 3')).toBeDefined()
  expect([...container.querySelectorAll('.gap-hole')].map((h) => h.textContent)).toEqual(['2', '3'])
})
