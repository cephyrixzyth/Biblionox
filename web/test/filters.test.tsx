import { BiblionoxClient } from '@biblionox/api-client'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { rulesFromQuery, rulesToQuery } from '../src/library/address'
import { Library } from '../src/pages/Library'
import { parseRoute } from '../src/router'

let asked: URLSearchParams[] = []
const facets = { genres: [{ value: 'fantasy', name: 'Fantasy', books: 2 }], tags: [], publishers: [], languages: [{ value: 'es', name: 'es', books: 1 }], years: { min: 1969, max: 2021 } }

function client() {
  const fetchImpl = vi.fn(async (url: URL) => {
    if (url.pathname === '/api/v2/works') {
      asked.push(url.searchParams)
      return Response.json({ total: 0, works: [] })
    }
    if (url.pathname === '/api/v2/library/facets') return Response.json(facets)
    if (url.pathname === '/api/v2/libraries') return Response.json({ libraries: [] })
    return Response.json({ error: 'Not found' }, { status: 404 })
  })
  return new BiblionoxClient('http://test.invalid', 't', fetchImpl as unknown as typeof fetch)
}

const page = (c: BiblionoxClient, hash: string) => (
  <AppContext.Provider value={{ client: c, user: { id: 'u', username: 'u', role: 'admin' }, signOut: () => undefined }}>
    <Library route={parseRoute(hash)} />
  </AppContext.Provider>
)

beforeEach(() => {
  asked = []
  localStorage.clear()
  window.location.hash = '#/library'
})
afterEach(cleanup)

describe('library filters', () => {
  it('writes filters into the address and reads them back', () => {
    const rules = { q: 'a & b', genres: ['fantasy', 'sci-fi'], publishers: ['A/B? Books'], yearFrom: 1990, favourite: true, sort: 'added' as const }
    const route = parseRoute(`#/library?${rulesToQuery(rules)}`)
    expect(route).toMatchObject({ name: 'library', id: undefined })
    expect(rulesFromQuery(route.name === 'library' ? route.query : '')).toEqual(rules)
    expect(parseRoute('#/library/l1?tags=x')).toEqual({ name: 'library', id: 'l1', query: 'tags=x' })
    expect(rulesFromQuery('yearFrom=abc&sort=sideways')).toEqual({})
  })

  it('opens with the filters in the address, takes more, and clears when the address does', async () => {
    const c = client()
    const view = render(page(c, '#/library?genres=fantasy&yearTo=2000'))
    await waitFor(() => expect(asked.at(-1)?.getAll('genres')).toEqual(['fantasy']))
    expect(asked.at(-1)?.get('yearTo')).toBe('2000')
    expect(await screen.findByRole('button', { name: 'Stop filtering by Fantasy' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'es' } })
    await waitFor(() => expect(asked.at(-1)?.get('languages')).toBe('es'))
    expect(window.location.hash).toBe('#/library?genres=fantasy&languages=es&yearTo=2000')
    await act(async () => view.rerender(page(c, '#/library')))
    await waitFor(() => expect(asked.at(-1)?.get('genres')).toBeNull())
  })

  it('counts what is on, takes one filter off, and clears the rest but not the words or the order', async () => {
    render(page(client(), '#/library?q=sea&format=audiobook&favourite=1&yearTo=2000&sort=added'))
    expect(await screen.findByRole('button', { name: 'Filters (3)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop filtering by Audiobook' }))
    await waitFor(() => expect(asked.at(-1)?.get('format')).toBeNull())
    expect(screen.getByRole('button', { name: 'Filters (2)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(asked.at(-1)?.get('favourite')).toBeNull())
    expect(asked.at(-1)?.get('q')).toBe('sea')
    expect(asked.at(-1)?.get('sort')).toBe('added')
    expect(screen.queryByRole('button', { name: /^Stop filtering/ })).toBeNull()
  })
})
