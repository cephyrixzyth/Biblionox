import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ReaderChrome } from '../src/readers/ReaderChrome'

afterEach(cleanup)

it('puts the whole bar away, and brings it back', () => {
  render(
    <ReaderChrome workId="w" title="Low Water">
      <input aria-label="Search" defaultValue="tide" />
    </ReaderChrome>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Hide the bar' }))
  expect(screen.queryByRole('link', { name: 'Back to book' })).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
  const show = screen.getByRole('button', { name: 'Show the bar' })
  expect(document.activeElement).toBe(show)
  fireEvent.click(show)
  expect(screen.getByRole('link', { name: 'Back to book' })).toBeTruthy()
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('tide')
  // Escape brings it back too.
  fireEvent.click(screen.getByRole('button', { name: 'Hide the bar' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('link', { name: 'Back to book' })).toBeTruthy()
})
