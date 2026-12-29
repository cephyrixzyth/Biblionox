import type { WorkDetail } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { citations, type Citable } from '../src/journal/citations'
import { Habits } from '../src/journal/Habits'
import { fromScale, toScale } from '../src/journal/ratingScale'
import { OwnDetailsPanel } from '../src/journal/OwnDetails'
import { Stars } from '../src/journal/Stars'
import { setReaderPrefs } from '../src/lib/prefs'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setReaderPrefs({ ratingScale: 'stars' })
})

const book: Citable = { title: 'Low Water & Other Tides', subtitle: 'A Life', authors: ['Ada Marsh', 'Luz Vidal'], year: 1987, publisher: 'Harbor Press', isbn: '9780306406157' }

it('writes a book in the common citation styles', () => {
  const c = citations(book)
  expect(c.apa).toBe('Marsh, A., & Vidal, L. (1987). Low Water & Other Tides: A Life. Harbor Press.')
  expect(c.mla).toBe('Marsh, Ada, and Luz Vidal. Low Water & Other Tides: A Life. Harbor Press, 1987.')
  expect(c.chicago).toBe('Marsh, Ada, and Luz Vidal. Low Water & Other Tides: A Life. Harbor Press, 1987.')
  expect(c.bibtex).toBe('@book{marsh1987low,\n  title = {Low Water \\& Other Tides: A Life},\n  author = {Marsh, Ada and Vidal, Luz},\n  year = {1987},\n  publisher = {Harbor Press},\n  isbn = {9780306406157}\n}')
  expect(c.ris).toBe('TY  - BOOK\nTI  - Low Water & Other Tides: A Life\nAU  - Marsh, Ada\nAU  - Vidal, Luz\nPY  - 1987\nPB  - Harbor Press\nSN  - 9780306406157\nER  - ')
})

it('leaves out what a book does not say, and shortens long lists of authors', () => {
  expect(citations({ title: 'Beowulf', authors: [] }).apa).toBe('Beowulf. (n.d.).')
  expect(citations({ title: 'Beowulf', authors: [] }).mla).toBe('Beowulf.')
  expect(citations({ title: 'T', authors: ['A One', 'B Two', 'C Three'] }).mla).toBe('One, A, et al. T.')
  expect(citations({ title: 'T', authors: ['Plato'] }).apa).toBe('Plato. (n.d.). T.')
})

it('turns stars into other scales and back without moving them', () => {
  expect([toScale(4.5, 'ten'), toScale(4.25, 'hundred'), toScale(3, 'stars')]).toEqual([9, 85, 3])
  for (let r = 0.25; r <= 5; r += 0.25) for (const s of ['ten', 'hundred'] as const) expect(fromScale(toScale(r, s), s)).toBe(r)
  expect(fromScale(87, 'hundred')).toBe(4.25)
  expect(fromScale(0, 'ten')).toBeNull()
})

it('rates in points out of ten when that is chosen', () => {
  setReaderPrefs({ ratingScale: 'ten' })
  const onChange = vi.fn()
  render(<Stars value={4} onChange={onChange} />)
  const box = screen.getByRole('spinbutton') as HTMLInputElement
  expect(box.value).toBe('8')
  fireEvent.change(box, { target: { value: '9.5' } })
  fireEvent.blur(box)
  expect(onChange).toHaveBeenCalledWith(4.75)
})

it('ticks the reminder at once, and takes it back when it could not be saved', async () => {
  let answer: (r: Response) => void = () => undefined
  const habits = { remindAt: null, remindDays: [1], restDays: [], tz: 'UTC' }
  vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => (init?.method === 'PUT' ? new Promise<Response>((r) => (answer = r)) : Promise.resolve(Response.json(habits)))))
  render(<Habits />)
  const box = (await screen.findByLabelText('Remind me to read')) as HTMLInputElement
  fireEvent.click(box)
  expect(box.checked).toBe(true)
  answer(Response.json({ error: 'No room' }, { status: 500 }))
  await screen.findByRole('alert')
  expect(box.checked).toBe(false)
})

it('saves a field of your own beside the others', async () => {
  const saved: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const now = { source: null, status: null, heat: null, tropes: [], fields: { Bookclub: 'March' }, thoughts: {} }
    if (init?.method === 'PUT') {
      const change = JSON.parse(String(init.body))
      saved.push(change)
      return Response.json({ ...now, ...change })
    }
    return Response.json(url.endsWith('/journal/details') ? { statuses: [], sources: [], tropes: [], fields: [{ name: 'Edition', values: [] }] } : now)
  }))
  render(<OwnDetailsPanel work={{ id: 'w1', title: 'Low Water', contributors: [], editions: [] } as unknown as WorkDetail} />)
  fireEvent.change(await screen.findByLabelText('New field'), { target: { value: 'Edition' } })
  fireEvent.change(screen.getByLabelText('Its value'), { target: { value: 'First' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add field' }))
  await waitFor(() => expect(saved).toEqual([{ fields: { Bookclub: 'March', Edition: 'First' } }]))
})
