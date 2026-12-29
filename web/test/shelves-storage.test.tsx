import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { Shelf, ShelvesPage } from '../src/shelves/Shelves'
import { StoragePage } from '../src/tools/StoragePage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

const shelf = (id: string, name: string, parentId: string | null = null) => ({ id, name, kind: 'manual', rules: null, books: 1, covers: [], parentId })
const all = [shelf('a', 'Places'), shelf('b', 'Coasts', 'a'), shelf('c', 'Harbours', 'b'), shelf('d', 'Gifts')]
const client = {
  shelves: async () => ({ shelves: all }),
  shelf: async (id: string) => ({ ...all.find((s) => s.id === id)!, total: 0, works: [] }),
  libraries: async () => ({ libraries: [] }),
  updateShelf: vi.fn(async () => all[1]),
  createShelf: vi.fn(async () => all[1]),
  coverUrl: () => '',
  fileUrl: () => '',
  shareLinks: async () => ({ links: [] })
}
const show = (el: React.ReactNode) => render(<AppContext.Provider value={{ client, user: { id: 'u', role: 'admin' }, signOut: () => undefined } as never}>{el}</AppContext.Provider>)

it('lists the outer shelves, and says how many stand inside', async () => {
  show(<ShelvesPage />)
  const places = await screen.findByRole('link', { name: /Places/ })
  expect(places.textContent).toContain('1 shelf inside')
  expect(screen.queryByRole('link', { name: /Coasts/ })).toBeNull()
  expect(screen.getByRole('link', { name: /Gifts/ }).textContent).not.toContain('inside')
})

it('shows the way back up and the shelves inside, and moves a shelf', async () => {
  show(<Shelf id="b" />)
  expect((await screen.findByRole('link', { name: 'Places' })).getAttribute('href')).toContain('a')
  expect(screen.getByRole('link', { name: /Harbours/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
  const inside = screen.getByLabelText('Inside')
  // Not itself, and not one that stands in it.
  expect(within(inside).getAllByRole('option').map((o) => o.textContent)).toEqual(['No other shelf', 'Gifts', 'Places'])
  fireEvent.change(inside, { target: { value: 'd' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(client.updateShelf).toHaveBeenCalledWith('b', { name: 'Coasts', parentId: 'd' }))
})

it('shows what the libraries take up', async () => {
  localStorage.setItem('biblionox.token', 't')
  const body = { total: { bytes: 3 * 1024 ** 3, files: 12 }, libraries: [{ id: 'l', name: 'Spoken', bytes: 3 * 1024 ** 3, files: 12 }], formats: [{ format: 'audiobook', bytes: 3 * 1024 ** 3, files: 12 }], biggest: [{ workId: 'w', title: 'Long', bytes: 2 * 1024 ** 3 }] }
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })))
  show(<StoragePage />)
  expect((await screen.findByRole('table', { name: 'By library' })).textContent).toContain('Spoken3.0 GB12')
  expect(screen.getByRole('table', { name: 'By kind' }).textContent).toContain('Audiobook')
  expect(screen.getByRole('link', { name: 'Long' }).getAttribute('href')).toContain('w')
  expect(screen.getByText('3.0 GB in 12 files')).toBeTruthy()
})
