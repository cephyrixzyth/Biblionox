import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import * as tools from '../src/tools/api'
import { ChangeList } from '../src/trackers/ChangeList'

const change = (id: string, over: object) => ({ id, kind: 'edit', by: 'ada', from: null, at: '2026-05-04T10:00:00Z', fields: ['title'], ...over })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('lists the changes, and undoes the latest one only', async () => {
  const api = vi.spyOn(tools, 'api')
  api.mockResolvedValueOnce({ changes: [change('b', { kind: 'match', by: null, from: 'builtin.open-library', fields: ['title', 'authors', 'genres', 'coverUrl'] }), change('a', {})] })
  const onUndone = vi.fn()
  render(<ChangeList workId="w1" version={0} onUndone={onUndone} />)
  const rows = await screen.findAllByRole('listitem')
  expect(rows[0].textContent).toContain('Matched with open-library, on its own')
  expect(rows[0].textContent).toContain('Title, authors, genres, cover')
  expect(rows[1].textContent).toContain('Edited by ada')
  const undo = screen.getAllByRole('button', { name: 'Undo' })
  expect(undo).toHaveLength(1)
  expect(rows[0].contains(undo[0])).toBe(true)
  api.mockResolvedValue({ changes: [change('a', {})], writeJobId: null })
  fireEvent.click(undo[0])
  await waitFor(() => expect(api).toHaveBeenCalledWith('/works/w1/metadata/undo', 'POST', { id: 'b' }))
  await waitFor(() => expect(onUndone).toHaveBeenCalled())
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
})

it('shows nothing for a book never changed', async () => {
  const api = vi.spyOn(tools, 'api').mockResolvedValue({ changes: [] })
  const { container } = render(<ChangeList workId="w1" version={0} onUndone={() => undefined} />)
  await waitFor(() => expect(api).toHaveBeenCalled())
  expect(container.textContent).toBe('')
})
