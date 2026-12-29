import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { SeriesFamily } from '../src/library/SeriesFamily'
import { api } from '../src/tools/api'

vi.mock('../src/tools/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))
afterEach(cleanup)
const show = (role: string) =>
  render(
    <AppContext.Provider value={{ user: { role } } as never}>
      <SeriesFamily series={{ id: 's', name: 'Tides', works: [], parent: null, within: [{ id: 'k', name: 'Low Tides', place: '1', books: 2, covers: [] }] }} />
    </AppContext.Provider>
  )

it('lists the series inside, and only an admin can move it', () => {
  show('user')
  expect(screen.getByRole('link', { name: /1\. Low Tides/ }).getAttribute('href')).toContain('k')
  expect(screen.queryByText('Part of a bigger series')).toBeNull()
})

it('puts it in a bigger one', async () => {
  vi.mocked(api).mockResolvedValue({ parent: { id: 'c', name: 'The Coast', place: '2' }, within: [] })
  show('admin')
  fireEvent.change(screen.getByLabelText('The bigger series'), { target: { value: 'The Coast' } })
  fireEvent.change(screen.getByLabelText('Number in it'), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('link', { name: 'The Coast' })).toBeTruthy()
  expect(api).toHaveBeenCalledWith('/series/s/parent', 'PUT', { name: 'The Coast', place: '2' })
})
