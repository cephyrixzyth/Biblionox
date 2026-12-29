import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { OwnCopy } from '../src/account/OwnCopy'
import { ReadingSpeed } from '../src/journal/ReadingSpeed'
import * as tools from '../src/tools/api'

const client = { readingSpeed: vi.fn(async () => ({ wordsPerMinute: 250 as number | null, pagesPerHour: 50 as number | null, hours: 3.5 })) }
const show = (el: React.ReactNode) => render(<AppContext.Provider value={{ client, user: { id: 'u', role: 'user' }, signOut: () => undefined } as never}>{el}</AppContext.Provider>)
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows how fast someone reads, and nothing before it is known', async () => {
  show(<ReadingSpeed />)
  const box = await screen.findByRole('region', { name: 'Reading speed' })
  expect(box.textContent).toContain('250 words a minute')
  expect(box.textContent).toContain('50 pages an hour')
  cleanup()
  client.readingSpeed.mockResolvedValueOnce({ wordsPerMinute: null, pagesPerHour: null, hours: 0 })
  show(<ReadingSpeed />)
  await waitFor(() => expect(client.readingSpeed).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('region')).toBeNull()
})

it('downloads what is yours, and says when it cannot', async () => {
  const get = vi.spyOn(tools, 'download').mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('The server is away'))
  show(<OwnCopy />)
  const button = screen.getByRole('button', { name: 'Download my data' })
  fireEvent.click(button)
  await waitFor(() => expect(get).toHaveBeenCalledWith('/account/export', expect.stringMatching(/^biblionox-\d{4}-\d\d-\d\d\.json$/)))
  await waitFor(() => expect(button).toHaveProperty('disabled', false))
  fireEvent.click(button)
  expect((await screen.findByRole('alert')).textContent).toContain('The server is away')
})
