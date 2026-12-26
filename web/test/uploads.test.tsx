import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AddBooks } from '../src/tools/AddBooks'
import { sendUnit, sortPicked, type Unit } from '../src/tools/uploads'

const rules = { types: ['.epub', '.mp3'], maxSize: 1000, partSize: 1024 * 1024 }
const file = (name: string, content = 'x') => new File([content], name, { lastModified: 7 })
const never = new AbortController().signal

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('sorts what was picked into books', () => {
  const { units, skipped } = sortPicked(
    [
      { file: file('01.mp3'), folder: 'Long Walk' },
      { file: file('02.mp3'), folder: 'Long Walk' },
      { file: file('01.mp3'), folder: 'Trip/CD 1' },
      { file: file('lone.mp3'), folder: '' },
      { file: file('a.epub'), folder: 'Books' },
      { file: file('notes.docx'), folder: 'Books' },
      { file: file('empty.epub', ''), folder: '' },
      { file: file('big.epub', 'x'.repeat(1001)), folder: '' },
      { file: file('.DS_Store'), folder: 'Books' }
    ],
    rules
  )
  expect(units.map((u) => [u.folder, u.files.length])).toEqual([
    ['Long Walk', 2],
    ['Trip - CD 1', 1],
    [null, 1],
    [null, 1]
  ])
  expect(skipped).toEqual(['notes.docx', 'empty.epub', 'big.epub'])
})

/** A server that keeps what it gets, and answers parts as told first. */
function server(first: (number | 'break')[], limit = Infinity) {
  const got: Blob[] = []
  const sizes: number[] = []
  let received = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status })
    if (init.method === 'POST') return answer(200, url.endsWith('/finish') ? { added: ['x'] } : { id: 'u', received })
    const next = first.shift()
    if (next === 'break') throw new TypeError('Failed to fetch')
    const part = init.body as Blob
    if (part.size > limit) return new Response('<html>too large</html>', { status: 413 })
    if (typeof next === 'number') return answer(next, {})
    if (Number(new URL(url, 'http://x').searchParams.get('offset')) !== received) return answer(409, { received })
    got.push(part)
    sizes.push(part.size)
    received += part.size
    return answer(200, { received })
  }))
  return { sizes, received: () => received }
}
const unit = (size: number): Unit => ({ key: 'k', label: 'b', folder: null, files: [file('b.epub', 'x'.repeat(size))], size })

it('goes on after a broken connection, and sends smaller parts when a proxy refuses big ones', async () => {
  const size = 1_500_000
  const s = server(['break', 503], 600_000)
  const sent: number[] = []
  await sendUnit(unit(size), rules, (n) => sent.push(n), never, 1)
  expect(s.received()).toBe(size)
  expect(Math.max(...s.sizes)).toBe(512 * 1024)
  expect(sent.at(-1)).toBe(size)
})

it('gives up in the end, and stops when asked', async () => {
  server(Array(20).fill('break'))
  await expect(sendUnit(unit(10), rules, () => undefined, never, 1)).rejects.toThrow(/can't be reached/)
  server([], 100)
  await expect(sendUnit(unit(300_000), rules, () => undefined, never, 1)).rejects.toThrow(/request size/)
  server([])
  const control = new AbortController()
  control.abort()
  await expect(sendUnit(unit(10), rules, () => undefined, control.signal, 1)).rejects.toThrow()
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/finish'))).toBe(false)
})

it('shows how each chosen file fared, and which were left out', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status })
    if (!init.method || init.method === 'GET') return answer(200, { allowed: true, ready: true, unfinished: [], ...rules })
    if (init.method === 'PUT') return answer(200, { received: 1 })
    if (url.endsWith('/finish')) return answer(200, { added: ['a.epub'] })
    return String(init.body).includes('bad.epub') ? answer(507, { error: 'There is not enough room' }) : answer(200, { id: 'u', received: 0 })
  }))
  const onAdded = vi.fn()
  render(<AddBooks onAdded={onAdded} />)
  const input = await screen.findByLabelText('Choose files', { selector: 'input' })
  fireEvent.change(input, { target: { files: [file('a.epub'), file('bad.epub'), file('notes.docx')] } })
  expect(await screen.findByText('In the inbox')).toBeTruthy()
  expect(await screen.findByText('There is not enough room')).toBeTruthy()
  expect(screen.getByText(/Left out.*notes\.docx/)).toBeTruthy()
  expect(screen.getByText('1 of 2 added')).toBeTruthy()
  expect(await screen.findByRole('button', { name: 'Try the rest again' })).toBeTruthy()
  expect(onAdded).toHaveBeenCalledTimes(1)
})
