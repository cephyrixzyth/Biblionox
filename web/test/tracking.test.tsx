import type { ReadingGoal } from '@biblionox/api-client'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FinishBy } from '../src/journal/FinishBy'
import { dailyMinutes, MoreGoals } from '../src/journal/MoreGoals'
import { LogReading } from '../src/journal/LogReading'
import { api } from '../src/tools/api'

vi.mock('../src/tools/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.mocked(api).mockReset()
  vi.useRealTimers()
})
const goal = (g: Partial<ReadingGoal>): ReadingGoal => ({ id: 'g', metric: 'minutes', period: 'day', year: null, target: 30, progress: 10, ...g })

it('times a sitting through a reload, leaves out pauses, and fills in the minutes', async () => {
  vi.useFakeTimers({ now: new Date('2026-06-17T19:00:00Z') })
  const { unmount } = render(<LogReading workId="w" onLogged={() => undefined} />)
  fireEvent.click(screen.getByRole('button', { name: 'Start the timer' }))
  act(() => vi.advanceTimersByTime(10 * 60_000))
  unmount()
  render(<LogReading workId="w" onLogged={() => undefined} />)
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
  act(() => vi.advanceTimersByTime(30 * 60_000))
  fireEvent.click(screen.getByRole('button', { name: 'Carry on' }))
  act(() => vi.advanceTimersByTime(5 * 60_000))
  fireEvent.click(screen.getByRole('button', { name: 'Stop and log' }))
  expect((screen.getByLabelText('Minutes') as HTMLInputElement).value).toBe('15')
})

it('logs minutes and pages', async () => {
  vi.mocked(api).mockResolvedValue({ id: 's' })
  const onLogged = vi.fn()
  render(<LogReading workId="w" onLogged={onLogged} />)
  fireEvent.click(screen.getByRole('button', { name: 'Log reading by hand' }))
  fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '25' } })
  fireEvent.change(screen.getByLabelText('From page'), { target: { value: '10' } })
  fireEvent.change(screen.getByLabelText('To page'), { target: { value: '32' } })
  fireEvent.click(screen.getByRole('button', { name: 'Log it' }))
  await waitFor(() => expect(onLogged).toHaveBeenCalled())
  expect(vi.mocked(api).mock.calls[0]).toEqual(['/journal/works/w/sessions', 'POST', { minutes: 25, fromPage: 10, toPage: 32, startedAt: expect.any(String) }])
})

it('says what a day gets a book finished on time', () => {
  render(<FinishBy finishBy="2026-07-01" plan={{ days: 10, percentLeft: 75, percentPerDay: 7.5, pagesPerDay: 15 }} onChange={() => undefined} />)
  expect(screen.getByText(/15 pages a day/).textContent).toContain('10 days')
})

it('says so when the day has passed', () => {
  render(<FinishBy finishBy="2026-01-01" plan={{ days: 0, percentLeft: 75, percentPerDay: 75, pagesPerDay: null }} onChange={() => undefined} />)
  expect(screen.getByText(/has passed/)).toBeTruthy()
})

it('shows goals of every kind and adds one', async () => {
  vi.mocked(api).mockResolvedValue({})
  const onChange = vi.fn()
  render(<MoreGoals goals={[goal({ id: 'a' }), goal({ id: 'b', metric: 'pages', period: 'month', target: 300, progress: 120 })]} onChange={onChange} />)
  expect(screen.getByRole('progressbar', { name: '120 of 300 pages this month' })).toBeTruthy()
  // The daily minutes goal has its own form above.
  expect(screen.getAllByRole('progressbar')).toHaveLength(1)
  fireEvent.change(screen.getByLabelText('Count'), { target: { value: 'days' } })
  expect(screen.queryByRole('option', { name: 'A day' })).toBeNull()
  fireEvent.change(screen.getByLabelText('In'), { target: { value: 'week' } })
  fireEvent.change(screen.getByLabelText('Goal'), { target: { value: '5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add goal' }))
  await waitFor(() => expect(onChange).toHaveBeenCalled())
  expect(api).toHaveBeenCalledWith('/journal/goals', 'PUT', { metric: 'days', period: 'week', target: 5 })
})

it("never takes a weekly goal for today's", () => {
  expect(dailyMinutes([goal({ id: 'w', period: 'week' }), goal({ id: 'd' })])?.id).toBe('d')
  expect(dailyMinutes([goal({ period: 'week' })])).toBeUndefined()
})
