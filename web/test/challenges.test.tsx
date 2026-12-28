import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChallengesPage } from '../src/journal/ChallengesPage'
import { api } from '../src/tools/api'

vi.mock('../src/tools/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))
afterEach(cleanup)

const card = (done: boolean) => ({ id: 'c1', name: 'Winter card', createdAt: '2026-01-01', prompts: [{ id: 'p1', text: 'Set at sea', done, book: done ? { id: 'w1', title: 'Orbit Notes' } : null }, { id: 'p2', text: 'O', done: false, book: null }] })
let cards: unknown[] = []

beforeEach(() => {
  cards = [card(false)]
  vi.mocked(api).mockReset().mockImplementation(async (path: string, method = 'GET', body?: unknown) => {
    if (path === '/challenges/books') return { books: [{ id: 'w1', title: 'Orbit Notes' }, { id: 'w2', title: 'The Quiet Fields' }] }
    if (path === '/challenges' && method === 'GET') return { challenges: cards }
    if (path === '/challenges') return { ...card(false), id: 'c2', name: (body as { name: string }).name }
    if (method === 'PUT') return card((body as { done: boolean }).done)
    return undefined
  })
})

it('ticks a prompt off with a finished book', async () => {
  render(<ChallengesPage />)
  expect(await screen.findByText('0 of 2 done')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Set at sea/ }))
  fireEvent.change(await screen.findByLabelText('Book'), { target: { value: 'w1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Mark as done' }))
  expect(await screen.findByText('1 of 2 done')).toBeTruthy()
  expect(api).toHaveBeenCalledWith('/challenges/c1/prompts/p1', 'PUT', { done: true, workId: 'w1' })
  expect(screen.getByRole('link', { name: 'Orbit Notes' })).toBeTruthy()
})

it('offers only books that start with the letter for a one-letter prompt', async () => {
  render(<ChallengesPage />)
  fireEvent.click(await screen.findByRole('button', { name: /^O/ }))
  const book = (await screen.findByLabelText('Book')) as HTMLSelectElement
  await waitFor(() => expect([...book.options].map((o) => o.text)).toEqual(['No book', 'Orbit Notes']))
})

it('starts a card from A to Z', async () => {
  render(<ChallengesPage />)
  await screen.findByText('Winter card')
  fireEvent.change(screen.getByLabelText('Start from'), { target: { value: 'letters' } })
  fireEvent.click(screen.getByRole('button', { name: 'Start challenge' }))
  await waitFor(() => expect(vi.mocked(api).mock.calls.find((c) => c[1] === 'POST')).toBeTruthy())
  const body = vi.mocked(api).mock.calls.find((c) => c[1] === 'POST')![2] as { name: string; prompts: string[] }
  expect(body.prompts).toHaveLength(26)
  expect(body.name).toBe('A to Z')
})
