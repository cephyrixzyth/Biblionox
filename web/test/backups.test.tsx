import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Backups } from '../src/admin/Backups'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const overview = (extra = {}) => ({ database: 'sqlite', folder: '/data/backups', settings: { schedule: 'off', hour: 3, keep: 7 }, next: null, backups: [], ...extra })
const file = { name: 'biblionox-20260101-030000.tar.gz', size: 2048, at: '2026-01-01T03:00:00Z' }

function serve(answers: Record<string, unknown>) {
  const calls: { key: string; body: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${String(url).replace('/api/v2', '')}`
    calls.push({ key, body: init.body ? JSON.parse(String(init.body)) : undefined })
    return new Response(JSON.stringify(answers[key] ?? { error: 'Not found' }), { status: key in answers ? 200 : 404 })
  }))
  return calls
}

it('works on a database server too, and says how its contents are saved', async () => {
  serve({ 'GET /admin/backups': overview({ database: 'postgres' }) })
  render(<Backups />)
  expect(await screen.findByText(/This server uses PostgreSQL/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Back up now' })).toBeTruthy()
  expect(screen.getByLabelText('Make a backup by itself')).toBeTruthy()
})

it('sets the schedule and says what a check found', async () => {
  const calls = serve({
    'GET /admin/backups': overview({ backups: [file] }),
    'PUT /admin/backups/settings': overview({ backups: [file], settings: { schedule: 'daily', hour: 3, keep: 7 }, next: '2026-01-02T03:00:00Z' }),
    [`POST /admin/backups/${file.name}/check`]: { jobId: 'j' },
    'GET /jobs/j': { status: 'done', error: null, state: { check: { ok: false, problem: 'The archive is damaged', accounts: 0, books: 0, covers: 0 } } }
  })
  render(<Backups />)
  fireEvent.change(await screen.findByLabelText('Make a backup by itself'), { target: { value: 'daily' } })
  expect(await screen.findByText(/Next backup/)).toBeTruthy()
  expect(calls.find((c) => c.key.startsWith('PUT'))?.body).toEqual({ schedule: 'daily' })
  fireEvent.click(screen.getByRole('button', { name: `Check ${file.name}` }))
  expect(await screen.findByText("This backup can't be used: The archive is damaged")).toBeTruthy()
})
