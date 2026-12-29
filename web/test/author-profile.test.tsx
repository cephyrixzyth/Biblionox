import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { PeopleList, Person } from '../src/pages/People'

afterEach(cleanup)

const profile = { life: 'Wrote of the sea.\n\nLived by it.', born: '1901', died: '1980', picture: true, source: 'https://example.org/a', awards: [{ en: 'Tide Prize', es: 'Premio Marea', year: 1950 }, { en: 'Salt Medal', es: null, year: null }] }
const make = (found: typeof profile | null) => ({
  authorDetail: vi.fn(async () => ({ id: 'a', name: 'Ada Example', works: [], profile: found })),
  lookUpAuthor: vi.fn(async () => ({ profile })),
  forgetAuthor: vi.fn(async () => undefined),
  lookUpAuthors: vi.fn(async () => ({ jobId: 'j' })),
  authors: async () => ({ total: 1, authors: [{ id: 'a', name: 'Ada Example', books: 1, covers: [] }] }),
  fileUrl: () => 'x',
  authorPictureUrl: () => '/picture'
})
const show = (client: ReturnType<typeof make>, el: React.ReactNode, role = 'admin') => render(<AppContext.Provider value={{ client, user: { id: 'u', role }, signOut: () => undefined } as never}>{el}</AppContext.Provider>)

it('says who an author is', async () => {
  show(make(profile), <Person kind="authors" id="a" />, 'user')
  expect(await screen.findByText('Wrote of the sea.')).toBeTruthy()
  expect(screen.getByText('1901 – 1980')).toBeTruthy()
  expect(screen.getByRole('img', { name: 'Ada Example' }).getAttribute('src')).toBe('/picture')
  expect(screen.getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Tide Prize, 1950', 'Salt Medal'])
  expect(screen.getByRole('link', { name: 'Open Library' }).getAttribute('href')).toBe('https://example.org/a')
  expect(screen.queryByRole('button')).toBeNull()
})

it('lets an admin look one up, and take a wrong one off', async () => {
  const client = make(null)
  show(client, <Person kind="authors" id="a" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Find their picture and life' }))
  expect(await screen.findByText('Wrote of the sea.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'This is someone else' }))
  await waitFor(() => expect(screen.queryByText('Wrote of the sea.')).toBeNull())
  expect(client.forgetAuthor).toHaveBeenCalledWith('a')
})

it('says so when no one fits', async () => {
  const client = make(null)
  client.lookUpAuthor.mockResolvedValue({ profile: null } as never)
  show(client, <Person kind="authors" id="a" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Find their picture and life' }))
  expect((await screen.findByRole('status')).textContent).toContain('No one of this name')
})

it('looks up every author from the list, for an admin', async () => {
  const client = make(null)
  show(client, <PeopleList kind="authors" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Find pictures and lives' }))
  expect((await screen.findByRole('status')).textContent).toContain('in the background')
  expect(client.lookUpAuthors).toHaveBeenCalled()
  cleanup()
  show(client, <PeopleList kind="authors" />, 'user')
  await screen.findByRole('link', { name: /Ada Example/ })
  expect(screen.queryByRole('button', { name: 'Find pictures and lives' })).toBeNull()
})
