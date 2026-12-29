import type { ReadingInsights } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Breakdown, Records } from '../src/journal/Breakdown'
import { monthDays, monthRange, stepMonth } from '../src/journal/months'
import { MonthPage } from '../src/journal/MonthPage'
import { coverGrid } from '../src/journal/monthPicture'
import { parseRoute } from '../src/router'
import { api } from '../src/tools/api'

vi.mock('../src/tools/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))
vi.mock('../src/components/WorkCard', () => ({ Cover: () => <i /> }))
afterEach(cleanup)

const data: ReadingInsights = {
  from: '2026-06-01',
  to: '2026-06-30',
  timeZone: 'UTC',
  totals: { seconds: 7200, activeDays: 2, finished: 1 },
  before: { seconds: 3600, activeDays: 1, finished: 3 },
  groups: {
    genre: [{ name: 'Mystery', seconds: 7200, finished: 1 }],
    author: [{ name: 'Ada Marsh', seconds: 3600, finished: 0 }],
    language: [{ name: 'es', seconds: 3600, finished: 0 }],
    decade: [{ name: '1980', seconds: 3600, finished: 1 }],
    format: [{ name: 'audiobook', seconds: 3600, finished: 0 }]
  },
  hours: Array.from({ length: 24 }, (_, h) => (h === 21 ? 7200 : 0)),
  weekdays: [0, 7200, 0, 0, 0, 0, 0],
  finished: [{ workId: 'w', title: 'Low Water', authors: ['Ada Marsh'], date: '2026-06-03' }],
  records: { bestDay: { date: '2026-05-30', seconds: 12000 }, longestSitting: { seconds: 5400, date: '2026-05-30', workId: 'w', title: 'Low Water' }, bestMonth: { month: '2026-06', finished: 4 } }
}

it('works out months across years and leap days', () => {
  expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
  expect([stepMonth('2026-01', -1), stepMonth('2026-12', 1)]).toEqual(['2025-12', '2027-01'])
  // June 2026 starts on a Monday; August on a Saturday.
  expect(monthDays('2026-06').slice(0, 2)).toEqual(['2026-06-01', '2026-06-02'])
  expect(monthDays('2026-08').slice(0, 6)).toEqual([null, null, null, null, null, '2026-08-01'])
})

it('opens a month by its address, and Stats for one that is not a month', () => {
  expect(parseRoute('#/month/2026-06')).toEqual({ name: 'month', month: '2026-06' })
  expect(parseRoute('#/month/2026-13')).toEqual({ name: 'page', page: 'stats' })
})

it('shows time by genre, and by whatever else is chosen, in words people use', () => {
  render(<Breakdown data={data} />)
  expect(screen.getByRole('listitem', { name: /Mystery.*2 h.*1 finished/ })).toBeTruthy()
  const by = screen.getByLabelText('By')
  fireEvent.change(by, { target: { value: 'language' } })
  expect(screen.getByText('Spanish')).toBeTruthy()
  fireEvent.change(by, { target: { value: 'decade' } })
  expect(screen.getByText('1980s')).toBeTruthy()
  fireEvent.change(by, { target: { value: 'hour' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(24)
  fireEvent.change(by, { target: { value: 'weekday' } })
  expect(screen.getByRole('listitem', { name: /Tuesday.*2 h/ })).toBeTruthy()
})

it('shows personal records', () => {
  render(<Records records={data.records} />)
  expect(screen.getByText('3 h 20 min')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Low Water' })).toBeTruthy()
})

it('puts finished books on the days they were finished, next to the month before', async () => {
  vi.mocked(api).mockResolvedValue(data)
  render(<MonthPage month="2026-06" />)
  const day = await screen.findByRole('cell', { name: /3.*Low Water/ })
  expect(day.querySelector('a')!.getAttribute('href')).toContain('w')
  expect(screen.getByText('1 h more than the month before')).toBeTruthy()
  expect(screen.getByText('2 fewer than the month before')).toBeTruthy()
  expect(screen.getByRole('link', { name: /May 2026/ }).getAttribute('href')).toContain('month/2026-05')
  expect(vi.mocked(api).mock.calls[0][0]).toMatch(/^\/journal\/insights\?from=2026-06-01&to=2026-06-30&tz=/)
})

it("makes room for every cover in the picture", () => {
  for (const n of [0, 1, 2, 5, 12, 60]) {
    const g = coverGrid(n, 920, 940)
    expect(g.columns * (g.w + g.gap) - g.gap).toBeLessThanOrEqual(921)
    expect(Math.ceil(n / g.columns) * (g.h + g.gap) - g.gap).toBeLessThanOrEqual(940)
  }
})
