import { BiblionoxClient } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { rangeOf } from '../src/library/selection'
import { Library } from '../src/pages/Library'

const works = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((title, i) => ({
  id: `w${i + 1}`,
  title,
  contributors: [],
  series: [],
  formats: ['ebook'],
  progress: {},
  addedAt: '2026-01-01T00:00:00.000Z'
}))

let sent: { path: string; body: Record<string, unknown> }[] = []

function show(role = 'admin') {
  const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
    const p = url.pathname
    const body = init.body ? JSON.parse(String(init.body)) : {}
    if (init.method === 'POST') sent.push({ path: p, body })
    if (p === '/api/v2/works') return Response.json({ total: works.length, works })
    if (p === '/api/v2/work-ids') return Response.json({ total: 4, ids: works.map((w) => w.id) })
    if (p.startsWith('/api/v2/selection/'))
      return Response.json({ results: (body.workIds as string[]).map((workId) => (workId === 'w3' ? { workId, ok: false, error: 'not-found' } : { workId, ok: true, title: workId })) })
    if (p === '/api/v2/shelves') return Response.json({ shelves: [{ id: 's1', name: 'Later', kind: 'manual', books: 0 }] })
    if (p === '/api/v2/libraries') return Response.json({ libraries: [] })
    return Response.json({ error: 'Not found' }, { status: 404 })
  })
  const client = new BiblionoxClient('http://test.invalid', 't', fetchImpl as unknown as typeof fetch)
  render(
    <AppContext.Provider value={{ client, user: { id: 'u', username: 'u', role }, signOut: () => undefined }}>
      <Library />
    </AppContext.Provider>
  )
}

const card = (title: string) => screen.getByText(title, { selector: '.card-title' }).closest('button')!
const pressed = () => works.filter((w) => card(w.title).getAttribute('aria-pressed') === 'true').map((w) => w.title)

beforeEach(() => {
  sent = []
  localStorage.clear()
  window.location.hash = ''
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('selecting books', () => {
  it('takes a range either way round, starting at the first click', () => {
    expect(rangeOf(['a', 'b', 'c', 'd'], 'b', 'd')).toEqual(['b', 'c', 'd'])
    expect(rangeOf(['a', 'b', 'c', 'd'], 'c', 'a')).toEqual(['c', 'b', 'a'])
    expect(rangeOf(['a', 'b'], 'gone', 'b')).toEqual(['b'])
  })

  it('picks with click and Shift-click, selects all and leaves with Escape', async () => {
    show()
    await screen.findByText('Delta', { selector: '.card-title' })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(card('Beta'))
    fireEvent.click(card('Delta'), { shiftKey: true })
    expect(pressed()).toEqual(['Beta', 'Gamma', 'Delta'])
    fireEvent.click(screen.getByRole('button', { name: 'Select all in this view' }))
    expect(await screen.findByText('4 selected')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Actions on the selected books' })).toBeNull()
    expect(screen.getByText('Alpha', { selector: '.card-title' }).closest('a')).toBeTruthy()
  })

  it('numbers a series in the order picked and lists what was not done', async () => {
    show()
    await screen.findByText('Delta', { selector: '.card-title' })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(card('Gamma'))
    fireEvent.click(card('Alpha'))
    fireEvent.change(screen.getByLabelText('Series name'), { target: { value: 'Saga' } })
    fireEvent.click(screen.getByRole('button', { name: 'Number in the order chosen' }))
    expect(await screen.findByText('Done for 1 of 2.')).toBeTruthy()
    expect(sent[0]).toEqual({ path: '/api/v2/selection/books', body: { workIds: ['w3', 'w1'], action: 'series', name: 'Saga', start: 1 } })
    expect(within(screen.getByRole('region', { name: 'Actions on the selected books' })).getByText('Gamma: not found')).toBeTruthy()
  })

  it('asks before removing, saying how many', async () => {
    show()
    await screen.findByText('Delta', { selector: '.card-title' })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(card('Alpha'))
    fireEvent.click(card('Beta'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove from library' }))
    const box = await screen.findByRole('dialog', { name: 'Remove 2 books from the library?' })
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent).toEqual([])
  })

  it('shows no library-wide actions to other people', async () => {
    show('user')
    await screen.findByText('Delta', { selector: '.card-title' })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    expect(screen.queryByRole('button', { name: 'Remove from library' })).toBeNull()
    expect(screen.getByLabelText('Reading status')).toBeTruthy()
  })
})
