import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Periodicals } from '../src/pages/Periodicals'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('shows recent issues, filters by publication, and opens the ordinary book page', async () => {
  const publications = [{ id: 'moon', title: 'Moon Review' }, { id: 'river', title: 'River Review' }]
  const fixtures = [
    { id: 'winter', title: 'Winter Special', publication: 'Moon Review', issueDate: '2026-11-23', volume: null, issueLabel: null },
    { id: 'river7', title: 'Backwaters', publication: 'River Review', issueDate: '2026-01-10', volume: '2', issueLabel: '7' }
  ]
  const fetchIssues = vi.fn(async (request: string) => {
    const query = new URL(request, 'http://example.test').searchParams
    const issues = query.get('seriesId') === 'river' ? [fixtures[1]] : fixtures
    return new Response(JSON.stringify({ publications, issues, total: issues.length }))
  })
  vi.stubGlobal('fetch', fetchIssues)
  render(<Periodicals libraryId="magazines" name="Magazines" />)
  expect(await screen.findByRole('heading', { name: 'Recent issues' })).toBeDefined()
  expect((await screen.findByRole('link', { name: /Winter Special/ })).getAttribute('href')).toBe('#/work/winter')
  expect(screen.getByText('2026-11-23').getAttribute('datetime')).toBe('2026-11-23')
  fireEvent.change(screen.getByRole('combobox', { name: 'Publication' }), { target: { value: 'river' } })
  expect(await screen.findByRole('heading', { name: 'River Review' })).toBeDefined()
  expect(await screen.findByText(/Volume 2 · Issue 7/)).toBeDefined()
  expect(fetchIssues.mock.calls.at(-1)?.[0]).toContain('seriesId=river')
})
