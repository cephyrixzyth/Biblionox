import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Impressions } from '../src/journal/Impressions'
import { TextFacts } from '../src/journal/TextFacts'
import { api } from '../src/tools/api'

vi.mock('../src/tools/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))
afterEach(cleanup)

const mine = { aspects: { plot: 4 }, moods: ['tense'], pace: null, contentNotes: ['War'] }
const nobody = { people: 0, aspects: {}, moods: [], pace: [], contentNotes: [] }

it('saves a mood, the pace and a content note as they are chosen', async () => {
  vi.mocked(api).mockImplementation(async (_p: string, method = 'GET', body?: unknown) => (method === 'PUT' ? { ...mine, ...(body as object) } : { mine, others: nobody }))
  render(<Impressions workId="w" audio={false} />)
  const funny = await screen.findByRole('button', { name: 'Funny' })
  expect(screen.getByRole('button', { name: 'Tense' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(funny)
  await waitFor(() => expect(api).toHaveBeenCalledWith('/journal/works/w/impressions', 'PUT', { moods: ['tense', 'funny'] }))
  await waitFor(() => expect(funny.getAttribute('aria-pressed')).toBe('true'))
  fireEvent.change(screen.getByLabelText('Pace'), { target: { value: 'fast' } })
  await waitFor(() => expect(api).toHaveBeenCalledWith('/journal/works/w/impressions', 'PUT', { pace: 'fast' }))
  fireEvent.change(screen.getByLabelText('Add a content note'), { target: { value: 'Grief' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  await waitFor(() => expect(api).toHaveBeenCalledWith('/journal/works/w/impressions', 'PUT', { contentNotes: ['War', 'Grief'] }))
  expect(screen.queryByText('Narration')).toBeNull()
})

it("keeps other people's content notes folded away until asked for", async () => {
  vi.mocked(api).mockResolvedValue({ mine, others: { people: 2, aspects: { ending: 3.5 }, moods: [{ id: 'sad', count: 2 }], pace: [{ id: 'slow', count: 1 }], contentNotes: [{ text: 'Loss', count: 1 }] } })
  render(<Impressions workId="w" audio />)
  const loss = await screen.findByText(/Loss/)
  expect(loss.closest('details')!.open).toBe(false)
  expect(screen.getByText('Narration')).toBeTruthy()
})

it('says how long a book is and how it reads', async () => {
  vi.mocked(api).mockResolvedValue({ words: 84_211, ease: 72, partial: false })
  render(<TextFacts workId="w" />)
  expect((await screen.findByText(/84,000 words/)).textContent).toContain('Easy to read')
})

it('says nothing about a book whose text is not known', async () => {
  vi.mocked(api).mockResolvedValue({ words: null, ease: null, partial: false })
  const { container } = render(<TextFacts workId="w" />)
  await waitFor(() => expect(api).toHaveBeenCalled())
  expect(container.textContent).toBe('')
})
