import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { fromText, Parts, toText } from '../src/library/Parts'
import { api } from '../src/tools/api'

vi.mock('../src/tools/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))
afterEach(cleanup)
let parts = [{ id: 'a', title: 'Fog', authors: 'Mira Vale' as string | null, readAt: null as string | null }]
const show = (admin: boolean) =>
  render(
    <AppContext.Provider value={{ user: { role: 'user' } } as never}>
      <Parts workId="w" admin={admin} />
    </AppContext.Provider>
  )
beforeEach(() => {
  parts = [{ id: 'a', title: 'Fog', authors: 'Mira Vale', readAt: null }]
  vi.mocked(api).mockReset().mockImplementation(async (path: string, method = 'GET', body?: unknown) => {
    if (path.endsWith('/found')) return { titles: ['One', 'Two'] }
    if (method === 'GET') return { parts }
    if (path.endsWith('/read')) return { parts: [{ ...parts[0], readAt: (body as { read: boolean }).read ? '2026-01-01' : null }] }
    return { parts: (body as { parts: object[] }).parts.map((p, i) => ({ id: String(i), readAt: null, ...p })) }
  })
})

it('reads a line as a story and who wrote it', () => {
  expect(fromText('Fog / Mira Vale\n\nBell\tAda\nEither/Or')).toEqual([
    { title: 'Fog', authors: 'Mira Vale' },
    { title: 'Bell', authors: 'Ada' },
    { title: 'Either/Or', authors: null }
  ])
  expect(fromText(toText([{ title: 'Fog', authors: 'Mira Vale' }]))).toEqual([{ title: 'Fog', authors: 'Mira Vale' }])
})

it('ticks a story off', async () => {
  show(false)
  fireEvent.click(await screen.findByLabelText(/Fog/))
  expect(await screen.findByText('1 of 1 read')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

it('starts a list from the table of contents', async () => {
  parts = []
  show(true)
  fireEvent.click(await screen.findByRole('button', { name: 'List the stories inside' }))
  fireEvent.click(screen.getByRole('button', { name: 'Start from the table of contents' }))
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('One\nTwo'))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('0 of 2 read')).toBeTruthy()
})

it('takes a tick back when it could not be saved', async () => {
  show(false)
  const box = (await screen.findByLabelText(/Fog/)) as HTMLInputElement
  vi.mocked(api).mockRejectedValueOnce(new Error('Not now'))
  fireEvent.click(box)
  expect(await screen.findByText('Not now')).toBeTruthy()
  expect(box.checked).toBe(false)
})
