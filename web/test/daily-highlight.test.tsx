import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { DailyHighlight } from '../src/discover/DailyHighlight'

afterEach(cleanup)

const one = { id: 'a', text: 'The tide keeps its own calendar.', workId: 'w', locator: 'page:3', holdingId: null, workTitle: 'Harbor Signal', workAuthor: 'Sam Reader', bookTitle: null, bookAuthor: null }

it('shows the highlight and moves to another when asked not to show it again', async () => {
  let current: typeof one | null = one
  const skip = vi.fn(async () => {
    current = { ...one, id: 'b', text: 'A lantern left burning on the quay.' }
  })
  render(
    <AppContext.Provider value={{ client: { dailyHighlight: async () => ({ highlight: current }), skipDailyHighlight: skip } } as never}>
      <DailyHighlight title="Highlight of the day" />
    </AppContext.Provider>
  )
  expect(await screen.findByText('The tide keeps its own calendar.')).toBeDefined()
  expect(screen.getByRole('button', { name: 'Open in the book' })).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Don’t show this one again' }))
  await waitFor(() => expect(screen.getByText('A lantern left burning on the quay.')).toBeDefined())
  expect(skip).toHaveBeenCalledWith('a')
})
