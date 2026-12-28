import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Stocktake } from '../src/tools/Stocktake'
import { api } from '../src/tools/api'

vi.mock('../src/tools/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))
beforeEach(() => sessionStorage.clear())
afterEach(cleanup)

const copy = (id: string, title: string) => ({ id, title, room: 'Study', shelf: 'Low' })
const scan = (code: string) => {
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: code } })
  fireEvent.submit(box.closest('form')!)
}

it('lists what is missing and moves a misplaced book here', async () => {
  vi.mocked(api).mockImplementation(async (path: string) =>
    path === '/physical/stocktake' ? { found: [copy('a', 'Here')], missing: [copy('b', 'Gone')], misplaced: [copy('c', 'Stray')], lent: [], unknown: ['979'] } : undefined
  )
  const moved = vi.fn()
  render(<Stocktake shelfId="s1" onChanged={moved} />)
  scan('9780306406157')
  scan('9780804429573')
  expect(await screen.findByText('2 scanned')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Compare with the shelf' }))
  expect(await screen.findByText('Gone')).toBeTruthy()
  expect(api).toHaveBeenCalledWith('/physical/stocktake', 'POST', { shelfId: 's1', codes: ['9780306406157', '9780804429573'] })
  fireEvent.click(screen.getByRole('button', { name: 'Stray: move to this shelf' }))
  await waitFor(() => expect(moved).toHaveBeenCalled())
  expect(api).toHaveBeenCalledWith('/physical/copies/c', 'PATCH', { shelfId: 's1' })
})

it('keeps the scans when the page is left and opened again', async () => {
  const first = render(<Stocktake shelfId="s1" onChanged={() => undefined} />)
  scan('9780306406157')
  await screen.findByText('1 scanned')
  first.unmount()
  render(<Stocktake shelfId="s1" onChanged={() => undefined} />)
  expect(screen.getByText('1 scanned')).toBeTruthy()
})
