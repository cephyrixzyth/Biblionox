import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PageGrid } from '../src/readers/PageGrid'

afterEach(cleanup)

it('shows every page small, says which is open, and goes to the one chosen', async () => {
  const picture = vi.fn(async (i: number) => `/page/${i}`)
  const onOpen = vi.fn()
  render(<PageGrid total={3} page={1} marked={[2]} picture={picture} onOpen={onOpen} />)
  const pages = screen.getAllByRole('button')
  expect(pages).toHaveLength(3)
  expect(pages[1].getAttribute('aria-current')).toBe('page')
  expect(pages[0].getAttribute('aria-current')).toBeNull()
  expect(pages[2].textContent).toContain('Bookmarked')
  await waitFor(() => expect(pages[2].querySelector('img')?.getAttribute('src')).toBe('/page/2'))
  fireEvent.click(pages[2])
  expect(onOpen).toHaveBeenCalledWith(2)
})

it('still offers a page whose picture cannot be made', async () => {
  const onOpen = vi.fn()
  render(<PageGrid total={1} page={0} picture={async () => Promise.reject(new Error('no'))} onOpen={onOpen} />)
  fireEvent.click(await screen.findByRole('button', { name: /1/ }))
  expect(onOpen).toHaveBeenCalledWith(0)
})
