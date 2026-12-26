import { BiblionoxClient } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { readerPrefs } from '../src/lib/prefs'
import { Library } from '../src/pages/Library'

afterEach(cleanup)

describe('letter strip and cover size', () => {
  it('starts the list at a letter, goes back, and keeps the cover size', async () => {
    const offsets: (string | null)[] = []
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/v2/works') {
        offsets.push(url.searchParams.get('offset'))
        return Response.json({ total: 200, works: [{ id: 'w1', title: 'Mango', contributors: [], series: [], formats: [], progress: {} }] })
      }
      if (url.pathname === '/api/v2/library/letters') return Response.json({ letters: [{ letter: 'A', offset: 0 }, { letter: 'M', offset: 90 }] })
      if (url.pathname === '/api/v2/libraries') return Response.json({ libraries: [] })
      return Response.json({ error: 'Not found' }, { status: 404 })
    })
    const client = new BiblionoxClient('http://test.invalid', 't', fetchImpl as unknown as typeof fetch)
    render(
      <AppContext.Provider value={{ client, user: { id: 'u', username: 'u', role: 'user' }, signOut: () => undefined }}>
        <Library />
      </AppContext.Provider>
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Jump to M' }))
    await waitFor(() => expect(offsets.at(-1)).toBe('90'))
    expect(screen.getByRole('button', { name: 'Jump to B' })).toHaveProperty('disabled', true)
    fireEvent.click(await screen.findByRole('button', { name: 'Show earlier' }))
    await waitFor(() => expect(offsets.at(-1)).toBe('30'))

    fireEvent.click(screen.getByRole('button', { name: 'Large covers' }))
    expect(readerPrefs().coverSize).toBe('l')
    expect(document.querySelector('ul.grid.covers-l')).toBeTruthy()
  })
})
