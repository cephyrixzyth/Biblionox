import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AnnotationsPage } from '../src/tools/AnnotationsPage'
import { HealthPage } from '../src/tools/HealthPage'
import { InboxPage } from '../src/tools/InboxPage'
import { copyFromLocation, PhysicalPage } from '../src/tools/PhysicalPage'

// The photo of a shelf asks whether the server has an AI service; here it hasn't.
vi.mock('../src/context', () => ({ useApp: () => ({ client: { readingFeatures: async () => null } }) }))

type Handler = (method: string, path: string, body: unknown) => unknown
let calls: { method: string; path: string; body: unknown }[] = []

function serve(handler: Handler) {
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const path = String(url).replace(/^\/api\/v2/, '')
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
      calls.push({ method, path, body })
      const out = handler(method, path, body)
      if (out === undefined) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 })
      return new Response(JSON.stringify(out), { status: 200 })
    })
  )
}

beforeEach(() => localStorage.setItem('biblionox.token', 'token'))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('library tools pages', () => {
  it('asks to sign in without a session', () => {
    localStorage.clear()
    serve(() => ({}))
    render(<HealthPage />)
    expect(screen.getByText('Sign in to use this page.')).toBeTruthy()
  })

  it('shows health issues, filters them and runs a fix', async () => {
    let fixed = false
    serve((method, path) => {
      if (path === '/health')
        return {
          counts: { duplicate: 1, 'series-gap': fixed ? 0 : 1 },
          issues: [
            { id: 'duplicate:h', kind: 'duplicate', severity: 'warning', title: 'Tide Bells', detail: '2 identical files', fixes: ['remove-duplicate', 'ignore'] },
            ...(fixed ? [] : [{ id: 'series-gap:s', kind: 'series-gap', severity: 'info', title: 'Harbour', detail: 'Missing book 2', fixes: ['monitor-series', 'ignore'] }])
          ]
        }
      if (method === 'POST' && path === '/health/fix') return (fixed = true), { message: 'Series is now monitored for missing books' }
    })
    render(<HealthPage />)
    expect(await screen.findByText('Harbour')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Duplicates (1)' }))
    expect(screen.queryByText('Harbour')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All (2)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Watch for missing books' }))
    expect(await screen.findByText('Series is now monitored for missing books')).toBeTruthy()
    expect(calls.find((c) => c.path === '/health/fix')?.body).toEqual({ issueId: 'series-gap:s', fix: 'monitor-series' })
    await waitFor(() => expect(screen.queryByText('Harbour')).toBeNull())
  })

  it('looks up a typed ISBN and adds the picked match to a shelf', async () => {
    serve((method, path) => {
      if (path === '/physical/rooms') return { rooms: [{ id: 'r1', name: 'Study', shelves: [{ id: 's1', name: 'Top' }] }], counts: { s1: 3 } }
      if (path === '/physical/loans?status=open') return { loans: [] }
      if (path === '/physical/lookup')
        return { code: { kind: 'isbn', value: '9780306406157' }, existing: [], candidates: [{ title: 'The Lantern Orchard', authors: ['Mira Vale'], provider: 'p' }], errors: [] }
      if (method === 'POST' && path === '/physical/copies') return { holdingId: 'h1', workId: 'w1' }
      if (path === '/physical/copies/h1') return { id: 'h1', workId: 'w1', title: 'The Lantern Orchard', shelfId: 's1', room: 'Study', shelf: 'Top', loan: null, history: [] }
    })
    render(<PhysicalPage />)
    expect(await screen.findByText(/3 copies/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Scan or type a barcode'), { target: { value: '978-0-306-40615-7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }))
    expect(await screen.findByText('The Lantern Orchard')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Shelf'), { target: { value: 's1' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Add copy' })[0])
    expect(await screen.findByRole('article', { name: 'Copy of “The Lantern Orchard”' })).toBeTruthy()
    expect(calls.find((c) => c.path === '/physical/copies' && c.method === 'POST')?.body).toMatchObject({ isbn: '9780306406157', shelfId: 's1', candidate: { title: 'The Lantern Orchard' } })
  })

  it('adds one book after another to a shelf and undoes the last', async () => {
    let copies = 0
    serve((method, path, body) => {
      if (path === '/physical/rooms') return { rooms: [{ id: 'r1', name: 'Study', shelves: [{ id: 's1', name: 'Top' }] }], counts: {} }
      if (path.startsWith('/physical/loans')) return { loans: [] }
      if (path === '/physical/lookup') {
        const code = (body as { code: string }).code
        const owned = code === '222' ? [{ workId: 'w2', title: 'Salt Roads', format: 'physical', physicalCopies: 1 }] : []
        return { code: { kind: 'isbn', value: code }, existing: owned, candidates: [{ title: 'The Lantern Orchard', provider: 'p' }] }
      }
      if (method === 'POST' && path === '/physical/copies') return { holdingId: `h${++copies}` }
      if (method === 'DELETE') return {}
    })
    render(<PhysicalPage />)
    await screen.findByText(/^Top/)
    fireEvent.click(screen.getByLabelText('Scan many in a row'))
    fireEvent.change(screen.getByLabelText('Put them on'), { target: { value: 's1' } })
    const scan = (code: string) => {
      fireEvent.change(screen.getByLabelText('Scan or type a barcode'), { target: { value: code } })
      fireEvent.click(screen.getByRole('button', { name: 'Look up' }))
    }
    scan('111')
    scan('111')
    expect(await screen.findByRole('status')).toBeTruthy()
    await screen.findAllByText('Added “The Lantern Orchard”.')
    scan('222')
    await screen.findAllByText('You have “Salt Roads” already.')
    expect(calls.filter((c) => c.path === '/physical/copies')).toHaveLength(1)
    expect(calls.find((c) => c.path === '/physical/copies')?.body).toMatchObject({ isbn: '111', shelfId: 's1' })

    fireEvent.click(screen.getByRole('button', { name: 'Undo the last one' }))
    await waitFor(() => expect(screen.queryByText('Added “The Lantern Orchard”.')).toBeNull())
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/physical/copies/h1?undo=true')).toBe(true)
  })

  it('opens a copy from a scanned label link', () => {
    expect(copyFromLocation({ pathname: '/', hash: '#/physical/copy/0b9e4f9c-1111-4222-8333-944455556666' })).toBe('0b9e4f9c-1111-4222-8333-944455556666')
    expect(copyFromLocation({ pathname: '/copy/0b9e4f9c-1111-4222-8333-944455556666', hash: '' })).toBe('0b9e4f9c-1111-4222-8333-944455556666')
    expect(copyFromLocation({ pathname: '/', hash: '#/physical' })).toBeNull()
  })

  it('reviews an inbox item and adds it to a library', async () => {
    const item = {
      id: 'i1',
      path: '/inbox/Mira Vale - Tide Bells.epub',
      format: 'ebook',
      size: 10,
      detected: { title: 'Tide Bells', authors: ['Mira Vale'], from: 'filename', files: [{ path: '/inbox/Mira Vale - Tide Bells.epub' }] },
      candidates: [{ title: 'Tide Bells', authors: ['Mira Vale'], publisher: 'Sample House', provider: 'p' }]
    }
    const libs = [{ id: 'l1', name: 'Books', type: 'books', template: '{author}/{title}' }]
    let accepted = false
    serve((method, path) => {
      if (path === '/inbox') return { folder: '/inbox', items: accepted ? [] : [item] }
      if (path === '/inbox/i1') return { item, libraries: libs }
      if (path === '/rename/template') return { default: '{author}/{title}', tokens: ['author', 'title'], libraries: libs }
      if (path === '/rename/history') return { batches: [] }
      if (method === 'POST' && path === '/inbox/i1/accept') return (accepted = true), { workId: 'w1', batchId: 'b1' }
    })
    render(<InboxPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }))
    const dialog = await screen.findByRole('dialog')
    // The review sheet fills its form once the item has loaded.
    await waitFor(() => expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Tide Bells'))
    expect(dialog.textContent).toContain('{author}/{title}')
    fireEvent.click(screen.getByRole('button', { name: 'Use this' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add to library' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.find((c) => c.path === '/inbox/i1/accept')?.body).toMatchObject({ libraryId: 'l1', title: 'Tide Bells', authors: ['Mira Vale'], move: true, candidate: { publisher: 'Sample House' } })
    expect(await screen.findByText('Nothing waiting. New files in the inbox folder show up here.')).toBeTruthy()
  })

  it('groups highlights by book', async () => {
    serve((_m, path) => {
      if (path.startsWith('/annotations?'))
        return {
          annotations: [
            { id: 'a1', workId: 'w1', workTitle: 'Tide Bells', bookTitle: null, kind: 'highlight', text: 'Waves came', note: 'nice', source: 'app', createdAt: '2026-12-01T00:00:00Z' },
            { id: 'a2', workId: null, workTitle: null, bookTitle: 'Loose Pamphlet', kind: 'highlight', text: 'Paper', note: null, source: 'kobo', createdAt: '2026-12-01T00:00:00Z' }
          ]
        }
    })
    render(<AnnotationsPage />)
    expect(await screen.findByRole('heading', { name: 'Tide Bells' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Loose Pamphlet' })).toBeTruthy()
    expect(screen.getByText('Note: nice')).toBeTruthy()
  })
})
