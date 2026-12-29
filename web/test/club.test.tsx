import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { Club } from '../src/social/Club'
import { Taste } from '../src/social/Taste'

const book = (title: string) => ({ id: title, title, authors: ['Ada'], coverUrl: '' })
const pick = { id: 'p', work: book('Willow'), by: 'ben', mine: false, votes: 1, voted: false, voters: ['ben'] }
const detail = { id: 'g', plan: null, picks: [pick] }
const client = {
  fileUrl: () => '',
  authHeaders: () => ({}),
  voteForPick: vi.fn(async () => ({ ...detail, picks: [{ ...pick, votes: 2, voted: true, voters: ['ada', 'ben'] }] })),
  addGroupPick: vi.fn(async () => detail),
  removeGroupPick: vi.fn(async () => detail),
  startGroupPick: vi.fn(async () => detail),
  planGroup: vi.fn(async () => detail),
  works: vi.fn(async () => ({ works: [{ id: 'e', title: 'Ember', contributors: [] }] })),
  compareTaste: vi.fn(async () => ({ username: 'ben', shared: 2, match: 79, agree: [{ work: book('Tide'), mine: 5, theirs: 5 }], differ: [{ work: book('Ember'), mine: 4, theirs: 2 }], theirFavourites: [book('Willow')] }))
}
const show = (node: React.ReactNode) => render(<AppContext.Provider value={{ client, user: { id: 'u', role: 'user' } } as never}>{node}</AppContext.Provider>)
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('votes for a book, and says who else did', async () => {
  const changed = vi.fn()
  show(<Club group={detail as never} onChanged={changed} />)
  expect(screen.getByText('1 vote: ben')).toBeTruthy()
  const vote = screen.getByRole('button', { name: 'Vote for Willow' })
  expect(vote.getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(vote)
  await waitFor(() => expect(client.voteForPick).toHaveBeenCalledWith('p', true))
  await waitFor(() => expect(changed).toHaveBeenCalled())
})

it('puts a book up by its title', async () => {
  show(<Club group={detail as never} onChanged={() => undefined} />)
  fireEvent.change(screen.getByLabelText('Suggest a book'), { target: { value: 'emb' } })
  fireEvent.click(await screen.findByRole('button', { name: 'Suggest Ember' }))
  await waitFor(() => expect(client.addGroupPick).toHaveBeenCalledWith('g', 'e'))
})

it('asks before starting the next book with everyone', async () => {
  show(<Club group={detail as never} onChanged={() => undefined} />)
  fireEvent.click(screen.getByRole('button', { name: 'Read Willow next' }))
  expect(client.startGroupPick).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Start it and invite everyone' }))
  await waitFor(() => expect(client.startGroupPick).toHaveBeenCalledWith('p'))
})

it('saves the next meeting in the clock of whoever sets it', async () => {
  show(<Club group={detail as never} onChanged={() => undefined} />)
  fireEvent.click(screen.getByRole('button', { name: 'Plan the next meeting' }))
  fireEvent.change(screen.getByLabelText('When'), { target: { value: '2027-02-02T19:00' } })
  fireEvent.change(screen.getByLabelText('Where'), { target: { value: 'The blue café' } })
  fireEvent.change(screen.getByLabelText('Read up to (%)'), { target: { value: '50' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(client.planGroup).toHaveBeenCalledWith('g', { meetAt: new Date('2027-02-02T19:00').toISOString(), meetPlace: 'The blue café', readTo: 0.5 }))
})

it('shows two tastes side by side', async () => {
  show(<Taste userId="b" />)
  expect(await screen.findByText('79% alike, from 2 books you both rated')).toBeTruthy()
  const differ = screen.getByRole('list', { name: 'Where you differ' })
  expect(within(differ).getByText('You 4, ben 2')).toBeTruthy()
  expect(within(screen.getByRole('list', { name: "ben's favourites you haven't rated" })).getByRole('link', { name: /Willow/ })).toBeTruthy()
})
