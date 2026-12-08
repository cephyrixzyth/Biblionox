import { BiblionoxClient } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'

function fakeClient(ok: boolean) {
  const fetchImpl = vi.fn(async () =>
    ok
      ? new Response(JSON.stringify({ name: 'Biblionox', license: 'AGPL-3.0-only', source: 'https://example.com/src' }))
      : new Response('', { status: 503 })
  )
  return new BiblionoxClient('http://test.invalid', undefined, fetchImpl as unknown as typeof fetch)
}

afterEach(cleanup)

describe('App shell', () => {
  it('shows the licence and source link from the server', async () => {
    render(<App client={fakeClient(true)} />)
    expect(await screen.findByText('Source code')).toHaveProperty('href', 'https://example.com/src')
    expect(screen.getByRole('status').textContent).toContain('AGPL-3.0-only')
  })

  it('says when the server is unreachable', async () => {
    render(<App client={fakeClient(false)} />)
    expect(await screen.findByText("Can't reach the server")).toBeTruthy()
  })

  it('switches theme and remembers it', () => {
    render(<App client={fakeClient(true)} />)
    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'black' } })
    expect(document.documentElement.dataset.theme).toBe('black')
    expect(localStorage.getItem('theme')).toBe('black')
  })

  it('marks the current page in the navigation', () => {
    render(<App client={fakeClient(true)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Library' }))
    expect(screen.getByRole('button', { name: 'Library' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Library')
  })
})
