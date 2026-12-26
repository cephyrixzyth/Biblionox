import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { AppContext } from '../src/context'
import { BookTimeLeft } from '../src/journal/BookTimeLeft'
import { timeLeftText } from '../src/lib/timeLeft'

afterEach(cleanup)

const estimate = { holdingId: 'h', workId: 'w', format: 'ebook', fraction: 0.2, finished: false, secondsForBook: 14_200, secondsLeft: 11_360, finishInDays: 3, basis: 'book' as const }

const show = (holding: typeof estimate | (Omit<typeof estimate, 'finishInDays'> & { finishInDays: null })) =>
  render(
    <AppContext.Provider value={{ client: { timeLeft: async () => ({ holdings: { h: holding } }) } } as never}>
      <BookTimeLeft workId="w" holdingId="h" />
    </AppContext.Provider>
  )

it('words what is left, rounding long stretches', () => {
  expect(timeLeftText(11_360)).toBe('About 3 h 10 min left')
  expect(timeLeftText(720)).toBe('About 12 min left')
  expect(timeLeftText(30)).toBeNull()
  expect(timeLeftText(undefined)).toBeNull()
})

it('gives the likely finish date with the time left', async () => {
  show(estimate)
  expect((await screen.findByText(/About 3 h 10 min left/)).textContent).toContain('likely finished by')
})

it('leaves the date out when there is none', async () => {
  show({ ...estimate, finishInDays: null })
  expect((await screen.findByText(/About 3 h 10 min left/)).textContent).not.toContain('finished')
})
