import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { ChallengesPage } from '../src/journal/ChallengesPage'
import { api } from '../src/tools/api'

vi.mock('../src/tools/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))
afterEach(cleanup)

const card = (done: boolean) => ({ id: 'c1', name: 'Winter card', createdAt: '2026-01-01', prompts: [{ id: 'p1', text: 'Set at sea', done, book: done ? { id: 'w1', title: 'Orbit Notes' } : null }, { id: 'p2', text: 'O', done: false, book: null }] })
let cards: unknown[] = []
const show = () =>
  render(
    <AppContext.Provider value={{ user: {} } as never}>
      <ChallengesPage />
    </AppContext.Provider>
  )

beforeEach(() => {
  cards = [card(false)]
  vi.mocked(api).mockReset().mockImplementation(async (path: string, method = 'GET', body?: unknown) => {
    if (path === '/challenges/open') return { challenges: [{ id: 'o1', name: 'Sea card', by: 'ben', prompts: ['A storm'] }] }
    if (path === '/challenges/books') return { books: [{ id: 'w1', title: 'Orbit Notes' }, { id: 'w2', title: 'The Quiet Fields' }] }
    if (path === '/challenges' && method === 'GET') return { challenges: cards }
    if (path === '/challenges') return { ...card(false), id: 'c2', name: (body as { name: string }).name }
    if (method === 'PATCH') return { ...card(false), ...(body as object) }
    if (method === 'PUT') return card((body as { done: boolean }).done)
    return undefined
  })
})

it('ticks a prompt off with a finished book', async () => {
  show()
  expect(await screen.findByText('0 of 2 done')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Set at sea/ }))
  fireEvent.change(await screen.findByLabelText('Book'), { target: { value: 'w1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Mark as done' }))
  expect(await screen.findByText('1 of 2 done')).toBeTruthy()
  expect(api).toHaveBeenCalledWith('/challenges/c1/prompts/p1', 'PUT', { done: true, workId: 'w1' })
  expect(screen.getByRole('link', { name: 'Orbit Notes' })).toBeTruthy()
})

it('offers only books that start with the letter for a one-letter prompt', async () => {
  show()
  fireEvent.click(await screen.findByRole('button', { name: /^O/ }))
  const book = (await screen.findByLabelText('Book')) as HTMLSelectElement
  await waitFor(() => expect([...book.options].map((o) => o.text)).toEqual(['No book', 'Orbit Notes']))
})

it('starts a card from A to Z', async () => {
  show()
  await screen.findByText('Winter card')
  fireEvent.change(screen.getByLabelText('Start from'), { target: { value: 'letters' } })
  fireEvent.click(screen.getByRole('button', { name: 'Start challenge' }))
  await waitFor(() => expect(vi.mocked(api).mock.calls.find((c) => c[1] === 'POST')).toBeTruthy())
  const body = vi.mocked(api).mock.calls.find((c) => c[1] === 'POST')![2] as { name: string; prompts: string[] }
  expect(body.prompts).toHaveLength(26)
  expect(body.name).toBe('A to Z')
})

it("opens a card to others, shows how they are doing, and joins someone else's", async () => {
  cards = [{ ...card(false), open: false, others: [{ username: 'ben', done: 1, total: 2 }] }]
  show()
  const others = await screen.findByRole('list', { name: 'Others taking it on' })
  expect(others.textContent).toContain('ben')
  expect(others.textContent).toContain('1 of 2 done')
  fireEvent.click(screen.getByLabelText('Let others on this server join'))
  await waitFor(() => expect(api).toHaveBeenCalledWith('/challenges/c1', 'PATCH', { open: true }))
  fireEvent.click(await screen.findByRole('button', { name: 'Join Sea card' }))
  await waitFor(() => expect(api).toHaveBeenCalledWith('/challenges/open/o1', 'POST'))
})
