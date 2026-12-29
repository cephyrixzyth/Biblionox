import { expect, it } from 'vitest'
import { dayFromNow, daysUntil } from '../src/library/borrowedDays'

it('counts days by the calendar, whatever the hour', () => {
  const night = new Date(2026, 2, 28, 23, 50)
  expect(daysUntil('2026-03-28', night)).toBe(0)
  expect(daysUntil('2026-03-31', night)).toBe(3)
  expect(daysUntil('2026-03-27', night)).toBe(-1)
  expect(dayFromNow(21, night)).toBe('2026-04-18')
})
