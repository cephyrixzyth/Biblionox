import { BiblionoxClient } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { PickForMe } from '../src/library/PickForMe'

afterEach(cleanup)

describe('pick for me', () => {
  it('shows a book and why, and passes over it when another is asked for', async () => {
    const asked: URLSearchParams[] = []
    const fetchImpl = vi.fn(async (url: URL) => {
      asked.push(url.searchParams)
      const n = asked.length
      return Response.json(n < 3 ? { work: { id: `w${n}`, title: `Book ${n}`, contributors: [], series: [], formats: [] }, reason: { code: 'series', series: 'Saga' } } : { work: null })
    })
    const client = new BiblionoxClient('http://test.invalid', 't', fetchImpl as unknown as typeof fetch)
    render(
      <AppContext.Provider value={{ client, user: { id: 'u', username: 'u', role: 'user' }, signOut: () => undefined }}>
        <PickForMe rules={{ genres: ['fantasy'] }} />
      </AppContext.Provider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Pick for me' }))
    expect(await screen.findByText("You've finished other books in Saga.")).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('#/work/w1')
    fireEvent.click(screen.getByRole('button', { name: 'Another one' }))
    expect(await screen.findByRole('link', { name: 'Open' })).toBeTruthy()
    await vi.waitFor(() => expect(asked[1]?.get('skip')).toBe('w1'))
    expect(asked[1].get('genres')).toBe('fantasy')
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Another one' })).toHaveProperty('disabled', false))
    fireEvent.click(screen.getByRole('button', { name: 'Another one' }))
    expect(await screen.findByText('Nothing unread or unfinished matches these filters.')).toBeTruthy()
  })
})
