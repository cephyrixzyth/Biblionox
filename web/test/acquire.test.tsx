import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DownloadsPage } from '../src/acquire/DownloadsPage'
import { RequestsPage } from '../src/acquire/RequestsPage'
import { SourcesPage } from '../src/acquire/SourcesPage'
import { WantedPage } from '../src/acquire/WantedPage'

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

const signIn = (role: string) => {
  localStorage.setItem('biblionox.token', 'token')
  localStorage.setItem('biblionox.user', JSON.stringify({ id: 'u1', username: 'tester', role }))
}

beforeEach(() => signIn('user'))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

const salt = { id: 'w1', workId: 'k1', format: 'ebook', status: 'wanted', releaseDate: '2026-02-10', lastSearchedAt: null, title: 'Salt and Starlight', authors: ['Mira Vale'], series: null, position: null }
const glass = { ...salt, id: 'w2', status: 'upcoming', releaseDate: '2099-05-01', title: 'Glass Tide' }

describe('wanted page', () => {
  it('lists wanted books by tab, searches, picks a release and follows an author', async () => {
    serve((method, path) => {
      if (path.startsWith('/acquisition/wanted?')) return { wanted: [salt, glass] }
      if (path === '/acquisition/follows' && method === 'GET') return { follows: [] }
      if (path === '/acquisition/follows' && method === 'POST') return { id: 'f1' }
      if (path === '/acquisition/wanted/w1/search') return { jobId: 'j' }
      if (path === '/acquisition/wanted/w1/releases')
        return {
          errors: [{ indexer: 'Slow one', error: 'timed out' }],
          releases: [
            { key: 'i|a', title: 'Mira Vale - Salt and Starlight [EPUB]', indexer: 'Test', protocol: 'torrent', size: 2e6, seeders: 12, score: 150, rejections: [], infoUrl: null },
            { key: 'i|b', title: 'Mira Vale - Salt and Starlight [M4B]', indexer: 'Test', protocol: 'torrent', size: 2e8, seeders: 3, score: 90, rejections: ['Looks like an audiobook'], infoUrl: null }
          ]
        }
      if (path === '/acquisition/wanted/w1/grab') return { id: 'd1' }
    })
    render(<WantedPage />)
    expect(await screen.findByText('Salt and Starlight')).toBeTruthy()
    expect(screen.queryByText('Glass Tide')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Upcoming (1)' }))
    expect(screen.getByText('Glass Tide')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Wanted (1)' }))

    fireEvent.click(screen.getByRole('button', { name: 'Search now' }))
    expect(await screen.findByText(/Searching for "Salt and Starlight"/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Pick a release' }))
    const dialog = await screen.findByRole('dialog')
    expect(await screen.findByText('Mira Vale - Salt and Starlight [EPUB]')).toBeTruthy()
    expect(dialog.textContent).toContain('Slow one (timed out)')
    expect(screen.queryByText('Mira Vale - Salt and Starlight [M4B]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show passed-over releases (1)' }))
    expect(screen.getByText('Passed over: Looks like an audiobook')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Download' })[0])
    expect(await screen.findByText('Sent to the download client.')).toBeTruthy()
    expect(calls.find((c) => c.path === '/acquisition/wanted/w1/grab')?.body).toEqual({ key: 'i|a' })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Mira Vale' } })
    fireEvent.click(screen.getByLabelText('Audiobook'))
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(await screen.findByText(/Now following Mira Vale/)).toBeTruthy()
    expect(calls.find((c) => c.path === '/acquisition/follows' && c.method === 'POST')?.body).toEqual({ kind: 'author', name: 'Mira Vale', formats: ['ebook', 'audiobook'], since: null })
  })
})

describe('requests page', () => {
  it('finds a book, sends a request and shows the quota', async () => {
    let requests: unknown[] = []
    serve((method, path) => {
      if (path === '/requests' && method === 'GET') return { requests, quota: { limit: 5, days: 7, used: requests.length, left: 5 - requests.length } }
      if (path.startsWith('/requests/lookup')) return { candidates: [{ title: 'Harbor Lights', authors: ['Ada Example'], publishedDate: '2024' }] }
      if (path === '/requests' && method === 'POST') {
        requests = [{ id: 'r1', title: 'Harbor Lights', author: 'Ada Example', format: 'ebook', status: 'pending', note: null, reply: null, username: 'tester', createdAt: '2026-12-09T00:00:00Z' }]
        return requests[0]
      }
    })
    render(<RequestsPage />)
    expect(await screen.findByText('5 of 5 requests left this 7-day period.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Title, author or ISBN'), { target: { value: 'Harbor' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Send request' }))
    expect(await screen.findByText('Request sent: Waiting for an admin.')).toBeTruthy()
    expect(await screen.findByText('4 of 5 requests left this 7-day period.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeTruthy()
  })

  it('lets an admin decline with a reason', async () => {
    signIn('admin')
    serve((method, path) => {
      if (path === '/requests?all=1') return { requests: [{ id: 'r1', title: 'Quiet Valley', author: null, format: 'audiobook', status: 'pending', note: 'Please', reply: null, username: 'reader', createdAt: '2026-12-09T00:00:00Z' }], quota: { limit: 5, days: 7, used: 0, left: 5 } }
      if (path === '/requests/r1/decline') return { id: 'r1' }
    })
    render(<RequestsPage />)
    expect(await screen.findByText('Quiet Valley')).toBeTruthy()
    expect(screen.getByText(/from reader/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    fireEvent.change(screen.getByLabelText('Reason (shown to the person who asked)'), { target: { value: 'Not out yet' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Decline' })[1])
    await waitFor(() => expect(calls.find((c) => c.path === '/requests/r1/decline')?.body).toEqual({ reply: 'Not out yet' }))
  })
})

describe('downloads and sources', () => {
  it('shows download status, import checks and where the book was filed', async () => {
    serve((method, path) => {
      if (path === '/acquisition/downloads')
        return {
          downloads: [
            { id: 'd1', title: 'Night Ferry [EPUB]', format: 'ebook', protocol: 'torrent', status: 'failed', progress: 1, error: 'Import check failed: The file says "Other"', report: { checks: [{ name: 'title', ok: false, detail: 'The file says "Other"' }] }, origin: 'manual', createdAt: '2026-12-09T00:00:00Z' },
            { id: 'd2', title: 'Salt [EPUB]', format: 'ebook', protocol: 'torrent', status: 'imported', progress: 1, error: null, report: { checks: [], method: 'hardlink', folder: '/books/Mira Vale/Salt' }, origin: 'auto', createdAt: '2026-12-09T00:00:00Z' }
          ]
        }
    })
    render(<DownloadsPage />)
    expect(await screen.findByText('Import check failed: The file says "Other"')).toBeTruthy()
    expect(screen.getByText('Filed in /books/Mira Vale/Salt (hard link, seeding continues)')).toBeTruthy()
    expect(screen.getByText(/title: failed/)).toBeTruthy()
  })

  it('is for admins only, and adds an indexer from its settings form', async () => {
    render(<SourcesPage />)
    expect(screen.getByText('Only admins can change these settings.')).toBeTruthy()
    cleanup()
    signIn('admin')
    serve((method, path) => {
      if (path === '/acquisition/indexers' && method === 'GET') return { indexers: [] }
      if (path === '/acquisition/clients' && method === 'GET') return { clients: [] }
      if (path === '/acquisition/indexers/types')
        return { types: [{ pluginId: 'builtin.torznab', name: 'Torznab indexer', protocols: ['torrent'], settings: { properties: { url: { type: 'string', title: 'Indexer address' }, apiKey: { type: 'string', title: 'API key', secret: true } }, required: ['url'] } }] }
      if (path === '/acquisition/clients/types') return { types: [] }
      if (path === '/acquisition/profiles') return { profiles: [], defaults: { ebook: { formats: ['epub'] }, audiobook: { formats: ['m4b'] }, comic: { formats: ['cbz'] } } }
      if (path === '/acquisition/settings') return { mp3ToM4b: false, m4bBitrate: '64k', quota: { limit: 10, days: 7 }, autoApprove: ['admin'] }
      if (path === '/acquisition/blocklist') return { blocklist: [] }
      if (path === '/acquisition/indexers' && method === 'POST') return { id: 'i1' }
    })
    render(<SourcesPage />)
    await screen.findByRole('region', { name: 'Indexers' })
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0])
    fireEvent.change(await screen.findByLabelText('Indexer address'), { target: { value: 'http://indexer.example' } })
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'k' } })
    expect((screen.getByLabelText('API key') as HTMLInputElement).type).toBe('password')
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0])
    await waitFor(() => expect(calls.find((c) => c.path === '/acquisition/indexers' && c.method === 'POST')?.body).toMatchObject({ pluginId: 'builtin.torznab', name: 'Torznab indexer', settings: { url: 'http://indexer.example', apiKey: 'k' } }))
  })
})

describe('other listings of a follow', () => {
  it('shows why each was set aside and wants one anyway', async () => {
    const follow = { id: 'f1', kind: 'author', name: 'Mira Vale', formats: ['ebook'], since: null, lastCheckedAt: null, others: [{ key: 'harbor tales box set', title: 'Harbor Tales Box Set', authors: ['Mira Vale'], reason: 'bundle' }] }
    serve((method, path) => {
      if (path.startsWith('/acquisition/wanted?')) return { wanted: [] }
      if (path === '/acquisition/follows') return { follows: [follow] }
      if (path === '/acquisition/follows/f1/others/want') return { wanted: 1 }
    })
    render(<WantedPage />)
    expect(await screen.findByText('A box set or omnibus')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Want Harbor Tales Box Set anyway' }))
    expect(await screen.findByText('Harbor Tales Box Set is now wanted.')).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ key: 'harbor tales box set' })
  })
})

describe('linking a request by hand', () => {
  it('lets an admin search the library and pick the book', async () => {
    signIn('admin')
    const row = { id: 'r1', title: 'That blue one', author: null, format: 'ebook', status: 'pending', note: null, reply: null, username: 'reader', createdAt: '2026-01-01T00:00:00Z' }
    serve((_method, path) => {
      if (path.startsWith('/requests?')) return { requests: [row], quota: { limit: 10, days: 7, used: 0, left: 10 } }
      if (path.startsWith('/works?')) return { works: [{ id: 'k9', title: 'Blue Water', contributors: [{ name: 'Mira Vale', role: 'author' }], formats: ['ebook'] }] }
      if (path === '/requests/r1/link') return { ...row, status: 'available' }
    })
    render(<RequestsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Link to a book' }))
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Use Blue Water' }))
    await waitFor(() => expect(calls.find((c) => c.path === '/requests/r1/link')?.body).toEqual({ workId: 'k9' }))
  })
})

describe('reading lists', () => {
  it('previews a pasted list and adds what stays picked', async () => {
    serve((_method, path) => {
      if (path.startsWith('/acquisition/wanted?')) return { wanted: [] }
      if (path === '/acquisition/follows') return { follows: [] }
      if (path === '/acquisition/reading-list/preview')
        return { skipped: 0, rows: [{ key: 'a', line: 'x', status: 'found', title: 'Night Ferry', authors: [] }, { key: 'b', line: 'y', status: 'here', title: 'Glass Tide', authors: [] }] }
      if (path === '/acquisition/reading-list/add') return { added: 1 }
    })
    render(<WantedPage />)
    fireEvent.change(await screen.findByLabelText('Your list'), { target: { value: 'Night Ferry - Mira Vale' } })
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add to wanted (1)' }))
    expect(await screen.findByText('1 added to the wanted list.')).toBeTruthy()
    expect(calls.find((c) => c.path === '/acquisition/reading-list/add')?.body).toEqual({ keys: ['a'] })
  })
})

describe('a fallback format', () => {
  it('asks for the other format after some hours', async () => {
    serve((method, path) => {
      if (path.startsWith('/acquisition/wanted?')) return { wanted: [salt] }
      if (path === '/acquisition/follows') return { follows: [] }
      if (method === 'PATCH') return salt
    })
    render(<WantedPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Get the audiobook of Salt and Starlight if no ebook turns up' }))
    fireEvent.change(screen.getByLabelText('Hours to wait for the ebook'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ fallback: { format: 'audiobook', hours: 12 } }))
  })
})
