import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowsePage } from '../src/comics/BrowsePage'
import { FollowingPage } from '../src/comics/FollowingPage'
import { PullListPage } from '../src/comics/PullListPage'
import { radarText, splitList } from '../src/comics/strings'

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

beforeEach(() => {
  localStorage.setItem('biblionox.token', 'token')
  localStorage.setItem('biblionox.user', JSON.stringify({ id: 'u1', username: 'tester', role: 'user' }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  window.location.hash = ''
})

const radar = { state: 'expected' as const, expectedAt: '2026-12-14T09:00:00.000Z', intervalDays: 7, usualWeekday: 1 }
const follow = {
  id: 'f1',
  connectionId: 's1',
  sourceName: 'Host',
  catalogueId: '9001',
  seriesKey: '1',
  title: 'The Lighthouse Keeper',
  info: { coverUrl: null, catalogueName: 'Test Catalogue' },
  libraryId: null,
  monitor: 'all',
  groups: { prefer: ['Group B'], block: [], patienceDays: 0 },
  smartChecks: true,
  lastCheckedAt: '2026-12-09T10:00:00.000Z',
  nextCheckAt: '2026-12-09T16:00:00.000Z',
  lastError: null,
  counts: { downloaded: 2, wanted: 1, skipped: 1 },
  radar
}
const chapter = (id: string, name: string, status: string, extra = {}) => ({
  id,
  followId: 'f1',
  key: id,
  name,
  number: 1,
  numberText: '1',
  volume: null,
  scanlator: 'Group B',
  uploadedAt: '2026-12-08T10:00:00.000Z',
  foundAt: '2026-12-08T11:00:00.000Z',
  status,
  reason: null,
  error: null,
  pageCount: 3,
  workId: null,
  holdingId: null,
  ...extra
})

describe('comic strings', () => {
  it('describes the release radar in words', () => {
    expect(radarText(radar)).toMatch(/^Next chapter ~.+ · usually Mondays$/)
    expect(radarText({ ...radar, usualWeekday: null, intervalDays: 3.5 })).toMatch(/about every 3.5 days$/)
    expect(radarText({ ...radar, state: 'late' })).toBe('Running late')
    expect(radarText({ ...radar, state: 'unknown', expectedAt: null })).toBe('')
    expect(splitList(' A, ,B ,')).toEqual(['A', 'B'])
  })
})

describe('browse page', () => {
  it('browses a catalogue, opens a series and follows it', async () => {
    serve((method, path) => {
      if (path === '/comics/sources') return { sources: [{ id: 's1', name: 'Host', pluginId: 'builtin.extension-host', pluginName: 'Extension host', settings: {}, enabled: true, priority: 25, allowNsfw: false, lastError: null }] }
      if (path === '/comics/sources/s1/catalogues') return { catalogues: [{ id: '9001', name: 'Test Catalogue', lang: 'en', supportsLatest: true }] }
      if (path.startsWith('/comics/sources/s1/browse?')) return { items: [{ key: '1', title: 'The Lighthouse Keeper', coverUrl: '/api/v2/comics/covers/t1', followId: null }], hasMore: false, page: 1 }
      if (path.startsWith('/comics/sources/s1/series?'))
        return { series: { key: '1', title: 'The Lighthouse Keeper', coverUrl: null, authors: ['Ada Brook'], description: 'A keeper.', status: 'ongoing' }, chapters: [{ key: '11', name: 'Chapter 1', numberText: '1', scanlator: 'Group A', uploadedAt: null }], followId: null }
      if (path === '/libraries') return { libraries: [{ id: 'l1', name: 'Manga', type: 'manga' }, { id: 'l2', name: 'Books', type: 'books' }] }
      if (path === '/comics/follows' && method === 'POST') return { follow: { id: 'f1', title: 'The Lighthouse Keeper' } }
    })
    render(<BrowsePage />)
    fireEvent.click(await screen.findByRole('button', { name: /The Lighthouse Keeper/ }))
    expect(await screen.findByText('A keeper.')).toBeTruthy()
    expect(screen.getByText('Chapter 1')).toBeTruthy()
    // Only comics and manga libraries are offered.
    await screen.findByRole('option', { name: 'Manga' })
    expect(screen.queryByRole('option', { name: 'Books' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Preferred groups (comma-separated, best first)'), { target: { value: 'Group B, Group C' } })
    fireEvent.click(screen.getByRole('button', { name: 'Follow this series' }))
    expect(await screen.findByText(/Following The Lighthouse Keeper/)).toBeTruthy()
    const post = calls.find((c) => c.method === 'POST' && c.path === '/comics/follows')
    expect(post?.body).toMatchObject({ connectionId: 's1', catalogueId: '9001', seriesKey: '1', monitor: 'all', groups: { prefer: ['Group B', 'Group C'] } })
  })
})

describe('following page', () => {
  it('lists followed series with the radar, and downloads selected chapters', async () => {
    serve((method, path) => {
      if (path === '/comics/follows') return { follows: [follow] }
      if (path === '/comics/follows/f1') return { follow, chapters: [chapter('c2', 'Chapter 2', 'wanted'), chapter('c1', 'Chapter 1', 'downloaded', { workId: 'w1', holdingId: 'h1' })] }
      if (path === '/comics/chapters/download') return { queued: ['c2'] }
      if (path === '/comics/groups') return { groups: {} }
    })
    render(<FollowingPage />)
    expect(await screen.findByText('The Lighthouse Keeper')).toBeTruthy()
    expect(screen.getByText(/2 downloaded · 1 to download · 4 chapters/)).toBeTruthy()
    expect(screen.getByText(/usually Mondays/)).toBeTruthy()
    window.location.hash = '#/following/f1'
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    fireEvent.click(await screen.findByLabelText('Chapter 2'))
    expect(screen.getByRole('link', { name: 'Read' }).getAttribute('href')).toBe('#/read/w1/h1')
    fireEvent.click(screen.getByRole('button', { name: 'Download selected' }))
    expect(await screen.findByText('1 chapters queued.')).toBeTruthy()
    expect(calls.find((c) => c.path === '/comics/chapters/download')?.body).toEqual({ ids: ['c2'] })
  })
})

describe('pull list page', () => {
  it('shows the week and moves between weeks', async () => {
    const week = (w: string) => ({
      week: w,
      start: '2026-12-07T00:00:00.000Z',
      end: '2026-12-14T00:00:00.000Z',
      previous: '2026-W49',
      next: '2026-W51',
      chapters: w === '2026-W50' ? [{ ...chapter('c3', 'Ch. 3: The Storm', 'downloaded'), series: 'The Lighthouse Keeper', coverUrl: null, at: '2026-12-09T10:00:00.000Z' }] : [],
      expected: [],
      issues: []
    })
    serve((_m, path) => {
      if (path === '/comics/pull-list') return week('2026-W50')
      if (path === '/comics/pull-list?week=2026-W49') return week('2026-W49')
    })
    render(<PullListPage />)
    expect(await screen.findByText('Ch. 3: The Storm')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
    await waitFor(() => expect(calls.some((c) => c.path === '/comics/pull-list?week=2026-W49')).toBe(true))
    await waitFor(() => expect(screen.queryByText('Ch. 3: The Storm')).toBeNull())
  })
})
