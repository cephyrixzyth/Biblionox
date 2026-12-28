import { BiblionoxClient } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { seriesFormat, withGaps } from '../src/library/SeriesBooks'
import { Person } from '../src/pages/People'

afterEach(cleanup)

const work = (n: number) => ({ id: `w${n}`, title: `Book ${n}`, contributors: [{ id: 'c', name: 'Ada Example', role: 'author' }], series: [{ id: 's1', name: 'Saga', position: String(n) }], formats: ['audiobook'] })

describe('series page', () => {
  it('puts gaps in their places and asks in the format of the series', () => {
    expect(withGaps([work(1), work(3)], [2, 4], 's1').map((x) => (typeof x === 'number' ? x : x.id))).toEqual(['w1', 2, 'w3', 4])
    expect(seriesFormat([work(1)])).toBe('audiobook')
    expect(seriesFormat([{ formats: ['physical'] }])).toBe('ebook')
  })

  function show(role: string) {
    const sent: unknown[] = []
    const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
      if (url.pathname === '/api/v2/requests') {
        sent.push(JSON.parse(String(init.body)))
        return Response.json({ id: 'r1' })
      }
      return Response.json({ id: 's1', name: 'Saga', works: [work(1), work(3)], progress: { read: 1, total: 2, next: 'w3', gaps: [2] } })
    })
    const client = new BiblionoxClient('http://test.invalid', 't', fetchImpl as unknown as typeof fetch)
    render(
      <AppContext.Provider value={{ client, user: { id: 'u', username: 'u', role }, signOut: () => undefined }}>
        <Person kind="series" id="s1" />
      </AppContext.Provider>
    )
    return sent
  }

  it('shows how far you are and lets a missing book be asked for', async () => {
    const sent = show('requester')
    expect(await screen.findByText('1 of 2 read')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Read next: Book 3' }).getAttribute('href')).toBe('#/work/w3')
    fireEvent.click(screen.getByRole('button', { name: 'Ask for Saga number 2' }))
    expect(await screen.findByRole('button', { name: 'Asked for' })).toHaveProperty('disabled', true)
    expect(sent[0]).toMatchObject({ format: 'audiobook', title: 'Saga 2', author: 'Ada Example', candidate: { series: [{ name: 'Saga', position: '2' }] } })
  })

  it('offers no asking to a guest', async () => {
    show('guest')
    expect(await screen.findByText('Number 2 is missing')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Ask for/ })).toBeNull()
  })
})
