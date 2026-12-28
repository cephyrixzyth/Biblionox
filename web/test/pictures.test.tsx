import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Pictures } from '../src/readers/Pictures'
import { picturesOf } from '../src/readers/pictureList'

afterEach(cleanup)

const doc = (html: string) => new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html')
const section = (html: string) => ({ createDocument: async () => doc(html), resolveHref: (h: string) => `OPS/${h}` })
const view = (sections: unknown[]) => ({ book: { sections, loadBlob: async () => new Blob(['x']) }, getCFI: (i: number) => `epubcfi(/6/${i})`, goTo: vi.fn(async () => undefined) })

it('lists each picture once, where it first appears, with its description', async () => {
  const v = view([section('<img src="a.jpg" alt="A map">'), section('<p>x</p>'), section('<svg xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="b.png"/></svg><img src="a.jpg"><img src="https://elsewhere.example/c.png">')])
  const found = []
  for await (const p of picturesOf(v as never)) found.push(p)
  expect(found).toEqual([
    { href: 'OPS/a.jpg', alt: 'A map', cfi: 'epubcfi(/6/0)' },
    { href: 'OPS/b.png', alt: '', cfi: 'epubcfi(/6/2)' }
  ])
})

it('shows the pictures and goes to the page of the one chosen', async () => {
  URL.createObjectURL = () => 'blob:x'
  URL.revokeObjectURL = () => undefined
  const v = view([section('<img src="a.jpg" alt="A map">')])
  render(<Pictures view={v as never} onGone={() => undefined} />)
  fireEvent.click(await screen.findByRole('button', { name: 'A map' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Go to its page' }))
  expect(v.goTo).toHaveBeenCalledWith('epubcfi(/6/0)')
})

it('says so when a book has none', async () => {
  render(<Pictures view={view([section('<p>words</p>')]) as never} onGone={() => undefined} />)
  expect(await screen.findByText('This book has no pictures.')).toBeTruthy()
})
