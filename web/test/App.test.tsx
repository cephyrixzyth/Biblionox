import { BiblionoxClient } from '@biblionox/api-client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'

const work = {
  id: 'w1',
  title: 'The Night Garden',
  subtitle: null,
  sortTitle: 'Night Garden',
  language: 'en',
  contributors: [{ id: 'c1', name: 'Ada Example', role: 'author' }],
  series: [],
  formats: ['ebook', 'audiobook', 'physical'],
  progress: { h1: { fraction: 0.42, positionSec: null, locator: 'epubcfi(/6/4)', finished: false, device: 'web', at: '2026-12-01T00:00:00.000Z' } },
  addedAt: '2026-12-01T00:00:00.000Z'
}

const detail = {
  ...work,
  description: 'A book.',
  editions: [
    {
      id: 'e1',
      format: 'ebook',
      language: 'en',
      publisher: null,
      releaseDate: null,
      isbn: null,
      durationSec: null,
      contributors: [],
      holdings: [
        {
          id: 'h1',
          kind: 'local',
          libraryId: 'l1',
          store: null,
          room: null,
          shelf: null,
          files: [{ id: 'f1', name: 'night.epub', format: 'epub', mime: 'application/epub+zip', size: 10, trackIndex: null, durationSec: null, chapters: null, url: '/api/v2/files/f1' }]
        }
      ]
    },
    {
      id: 'e2',
      format: 'physical',
      language: 'en',
      publisher: null,
      releaseDate: null,
      isbn: null,
      durationSec: null,
      contributors: [],
      holdings: [{ id: 'h2', kind: 'physical', libraryId: null, store: null, room: 'Study', shelf: 'B3', files: [] }]
    }
  ]
}

function fakeClient({ online = true, signedIn = true, fresh = false } = {}) {
  const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
    if (!online) return new Response('', { status: 503 })
    const p = url.pathname
    if (p === '/api/v2/setup' && init.method === 'GET') return Response.json({ needed: fresh })
    if (p === '/api/v2/setup') {
      fresh = false
      return Response.json({ id: 'u1', token: 't' }, { status: 201 })
    }
    if (p === '/api/v2/about') return Response.json({ name: 'Biblionox', license: 'AGPL-3.0-only', source: 'https://example.com/src' })
    if (p === '/api/v2/login') {
      const b = JSON.parse(String(init.body))
      return b.password === 'right' ? Response.json({ token: 't', user: { id: 'u1', username: b.username, role: 'admin' } }) : Response.json({ error: 'Invalid' }, { status: 401 })
    }
    if (!signedIn) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    if (p === '/api/v2/me') return Response.json({ id: 'u1', username: 'ada', role: 'admin' })
    if (p === '/api/v2/libraries') return Response.json({ libraries: [{ id: 'l1', name: 'Books', type: 'ebook' }] })
    if (p === '/api/v2/continue') return Response.json({ works: [work] })
    if (p === '/api/v2/home')
      return Response.json({
        layout: { order: ['continue', 'recent', 'deals-digital', 'libraries'], hidden: [] },
        shelfNames: {},
        rows: [{ id: 'continue', about: null, link: null, works: [work] }],
        discovery: { enabled: true, sources: { 'deals-digital': 1 } }
      })
    if (p === '/api/v2/discover/deals-digital')
      return Response.json({
        shelf: 'deals-digital',
        pending: false,
        problems: [],
        items: [
          {
            key: 'shop:1',
            id: '1',
            title: 'Cheap Thrills',
            authors: ['Kim Writer'],
            format: 'ebook',
            url: 'https://shop.example/1',
            store: 'Shop',
            source: 'Shop',
            price: { amount: 1.99, currency: 'USD' },
            listPrice: { amount: 9.99, currency: 'USD' },
            discountPercent: 80,
            ownedWorkId: null
          }
        ]
      })
    if (p === '/api/v2/works') return Response.json({ total: 1, works: [work] })
    if (p === '/api/v2/works/w1') return Response.json(detail)
    return Response.json({ error: 'Not found' }, { status: 404 })
  })
  return new BiblionoxClient('http://test.invalid', signedIn ? 't' : undefined, fetchImpl as unknown as typeof fetch)
}

function signIn() {
  localStorage.setItem('biblionox.token', 't')
  localStorage.setItem('biblionox.user', JSON.stringify({ id: 'u1', username: 'ada', role: 'admin' }))
}

beforeEach(() => {
  localStorage.clear()
  window.location.hash = ''
})
afterEach(cleanup)

describe('sign-in', () => {
  it('asks to sign in, rejects a wrong password and lets the right one through', async () => {
    render(<App client={fakeClient({ signedIn: false })} />)
    fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'ada' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'right' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeTruthy()
    expect(localStorage.getItem('biblionox.token')).toBe('t')
  })
})

describe('first run', () => {
  it('creates the first admin on a new server, then signs in', async () => {
    render(<App client={fakeClient({ signedIn: false, fresh: true })} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Set up Biblionox' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'ada' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'right' } })
    fireEvent.change(screen.getByLabelText('Password again'), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create admin and sign in' }))
    expect((await screen.findByRole('alert')).textContent).toContain("don't match")
    fireEvent.change(screen.getByLabelText('Password again'), { target: { value: 'right' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create admin and sign in' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeTruthy()
  })
})

describe('signed in', () => {
  beforeEach(signIn)

  it('shows the licence and source link from the server', async () => {
    render(<App client={fakeClient()} />)
    expect(await screen.findByText('Source code')).toHaveProperty('href', 'https://example.com/src')
    expect(screen.getByText(/AGPL-3.0-only/)).toBeTruthy()
  })

  it('says when the server is unreachable', async () => {
    render(<App client={fakeClient({ online: false })} />)
    expect(await screen.findByText("Can't reach the server")).toBeTruthy()
  })

  it('switches theme and remembers it', () => {
    render(<App client={fakeClient()} />)
    // Dark to start with, whatever the system is set to.
    fireEvent.click(screen.getByRole('button', { name: /^Theme:\s*Dark$/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Reading room' }))
    expect(document.documentElement.dataset.theme).toBe('reading-room')
    expect(localStorage.getItem('theme')).toBe('reading-room')
    expect(screen.getByRole('button', { name: /^Theme:\s*Reading room$/ }).getAttribute('aria-expanded')).toBe('false')
  })

  it('shrinks the menu to icons, hides it, and remembers', () => {
    const { container, unmount } = render(<App client={fakeClient()} />)
    const shell = () => container.querySelector('.shell')!.className
    expect(shell()).toContain('menu-full')
    fireEvent.click(screen.getByRole('button', { name: 'Show icons only' }))
    expect(shell()).toContain('menu-icons')
    // Every page is still there by name, in sections that can no longer be folded.
    expect(screen.getByRole('link', { name: 'Series' }).getAttribute('title')).toBe('Series')
    fireEvent.keyDown(document, { code: 'Backslash', key: '|', ctrlKey: true, shiftKey: true })
    expect(shell()).toContain('menu-hidden')
    unmount()
    const again = render(<App client={fakeClient()} />)
    expect(again.container.querySelector('.shell')!.className).toContain('menu-hidden')
    fireEvent.click(screen.getByRole('button', { name: 'Show the sidebar' }))
    expect(again.container.querySelector('.shell')!.className).toContain('menu-full')
  })

  it('shows Continue with progress and format chips on home', async () => {
    render(<App client={fakeClient()} />)
    const section = (await screen.findByRole('heading', { name: 'Continue' })).closest('section')!
    expect(within(section).getByText('The Night Garden', { selector: '.card-title' })).toBeTruthy()
    expect(within(section).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
    expect(within(section).getByText('Ebook')).toBeTruthy()
    expect(within(section).getByText('Audiobook')).toBeTruthy()
  })

  it('shows deals from the shops with the discount, opening the shop in a new tab', async () => {
    render(<App client={fakeClient()} />)
    const section = (await screen.findByRole('heading', { name: 'Ebook and audiobook deals' })).closest('section')!
    const link = await within(section).findByRole('link', { name: /Cheap Thrills.*Shop \(opens in a new tab\)/ })
    expect(link.getAttribute('href')).toBe('https://shop.example/1')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(within(section).getByText('80% off')).toBeTruthy()
    expect(within(section).getByText('$1.99')).toBeTruthy()
  })

  it('lets a person hide and reorder home rows', async () => {
    const client = fakeClient()
    const saved: unknown[] = []
    client.saveHomeLayout = async (layout) => {
      saved.push(layout)
      return layout
    }
    render(<App client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Customise Home' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Recently added' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move Ebook and audiobook deals up' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saved).toEqual([{ order: ['continue', 'deals-digital', 'recent', 'libraries'], hidden: ['recent'] }]))
  })

  it('opens the library and marks it in the navigation', async () => {
    render(<App client={fakeClient()} />)
    act(() => {
      window.location.hash = '#/library'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(await screen.findByText('1 book')).toBeTruthy()
    // The full menu and the phone tab bar both have it; the stylesheet shows one at a time.
    const nav = screen.getByRole('navigation', { name: 'Main' })
    for (const link of within(nav).getAllByRole('link', { name: 'Library' })) expect(link.getAttribute('aria-current')).toBe('page')
  })

  it('shows a book with resume, shelf location and chips', async () => {
    window.location.hash = '#/work/w1'
    render(<App client={fakeClient()} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'The Night Garden' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Resume at 42%' }).getAttribute('href')).toBe('#/read/w1/h1')
    expect(screen.getByText('Study, shelf B3')).toBeTruthy()
    expect(screen.getByText('by Ada Example')).toBeTruthy()
  })

  it('opens the command palette with Ctrl+K and runs a command', async () => {
    render(<App client={fakeClient()} />)
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true })
    const box = await screen.findByRole('combobox', { name: 'Search books, pages and actions' })
    fireEvent.change(box, { target: { value: 'true black' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(document.documentElement.dataset.theme).toBe('black')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('signs out when the stored session has expired', async () => {
    render(<App client={fakeClient({ signedIn: false })} />)
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
  })
})
