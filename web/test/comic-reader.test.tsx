import { BiblionoxClient, type ComicViewInfo, type FileInfo, type HoldingInfo, type WorkDetail } from '@biblionox/api-client'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppContext } from '../src/context'
import { setReaderPrefs } from '../src/lib/prefs'
import { pageSizes } from '../src/readers/comic'
import ComicReader from '../src/readers/ComicReader'
import { href, parseRoute } from '../src/router'

/** Panels per page, by the order pages are looked at; the real finder needs a drawn picture. */
const found = vi.hoisted(() => ({ boxes: {} as Record<string, { x: number; y: number; width: number; height: number }[]> }))
vi.mock('../src/readers/comic-panels', async (original) => ({ ...(await original<object>()), panelsOf: async (url: string) => found.boxes[url] ?? [] }))

let calls: { method: string; path: string; body: unknown }[] = []
let view: ComicViewInfo
let pageCount = 6

const work = { id: 'w1', title: 'Harbour 1' } as WorkDetail
const holding = { id: 'h1' } as HoldingInfo
const file = { id: 'f1', name: 'Harbour 1.cbz', format: 'cbz', url: '/api/v2/files/f1', size: 1000 } as FileInfo

function cbz(count: number) {
  return zipSync(Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i + 1}.png`, new Uint8Array([i])])), { level: 0 })
}

/** Answers for the server; a route returns undefined to fall through to a 404. */
let extra: (method: string, path: string, body: unknown) => unknown = () => undefined

beforeEach(() => {
  calls = []
  extra = () => undefined
  pageCount = 6
  view = { book: null, series: null, defaults: { rtl: false } }
  let made = 0
  URL.createObjectURL = vi.fn(() => `blob:${made++}`)
  URL.revokeObjectURL = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/[?&]token=[^&]*/, '')
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
      calls.push({ method, path, body })
      if (path === '/api/v2/files/f1') return new Response(cbz(pageCount) as BlobPart)
      const out = extra(method, path, body) ?? (path === '/api/v2/holdings/h1/reading-view' ? view : path === '/api/v2/progress' ? {} : undefined)
      return new Response(JSON.stringify(out ?? { error: 'Not found' }), { status: out === undefined ? 404 : 200 })
    })
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  window.location.hash = ''
})

const client = new BiblionoxClient('http://books.example')

/** Waits for a page to be on screen, and for the reader to listen to the keys, which comes a moment after. */
async function pageUp(name: string) {
  const img = await screen.findByAltText(name)
  await act(async () => undefined)
  return img
}

function open(props: Partial<Parameters<typeof ComicReader>[0]> = {}) {
  return render(
    <AppContext.Provider value={{ client, user: { id: 'u1', username: 'tester', role: 'user' }, signOut: () => undefined }}>
      <ComicReader work={work} holding={holding} file={file} edition={{} as never} start={{ locator: null, fraction: 0 }} {...props} />
    </AppContext.Provider>
  )
}

const shown = () => [...document.querySelectorAll('.spread img')].map((i) => i.getAttribute('alt'))
const saves = () => calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/reading-view')).map((c) => c.body)

describe('comic reader view', () => {
  it('opens a right-to-left book so that the left side turns forward', async () => {
    view = { book: null, series: null, defaults: { rtl: true } }
    open()
    await pageUp('Page 1 of 6')
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(shown()).toEqual(['Page 2 of 6'])
  })

  it("applies the series' choice, with the book's own on top", async () => {
    view = { book: { rtl: false }, series: { id: 's1', name: 'Harbour', view: { layout: 'double', rtl: true } }, defaults: { rtl: false } }
    open()
    await pageUp('Page 1 of 6')
    expect(shown()).toEqual(['Page 1 of 6', 'Page 2 of 6'])
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(shown()).toEqual(['Page 3 of 6', 'Page 4 of 6'])
  })

  it('saves a change for the book, keeps it for the series when asked, and resets', async () => {
    view = { book: null, series: { id: 's1', name: 'Harbour', view: null }, defaults: { rtl: false } }
    open()
    await pageUp('Page 1 of 6')
    fireEvent.click(screen.getByRole('button', { name: 'Reading settings' }))
    fireEvent.click(screen.getByLabelText('Two pages'))
    await waitFor(() => expect(saves()).toEqual([{ scope: 'book', view: { layout: 'double' } }]))
    fireEvent.click(screen.getByRole('button', { name: 'Always for this series' }))
    await waitFor(() => expect(saves()[1]).toEqual({ scope: 'series', view: { layout: 'double', crop: false, panels: false, rtl: false } }))
    screen.getByText('Using your settings for Harbour.')
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true))
    // The layout last used on this device is still where an untouched book starts.
    expect(shown()).toEqual(['Page 1 of 6', 'Page 2 of 6'])
  })

  it('remembers the choice in this browser for reading without the server', async () => {
    view = { book: { layout: 'double' }, series: null, defaults: { rtl: false } }
    open()
    await pageUp('Page 1 of 6')
    await waitFor(() => expect(shown()).toHaveLength(2))
    cleanup()
    view = undefined as never
    open()
    await pageUp('Page 1 of 6')
    expect(shown()).toHaveLength(2)
  })
})

describe('panel by panel', () => {
  const half = (x: number) => ({ x, y: 0, width: 0.5, height: 1 })
  const status = () => document.querySelector('.comic-panel [role=status]')?.textContent ?? null
  const press = async (key: string) => {
    fireEvent.keyDown(document.body, { key })
    await act(async () => undefined)
  }
  beforeEach(() => {
    // Pages 1 and 3 have two panels each; page 2 has none that can be told apart.
    found.boxes = { 'blob:0': [half(0), half(0.5)], 'blob:2': [half(0), half(0.5)] }
  })

  it('goes through the panels of a page, then turns it, and back again', async () => {
    view = { book: { panels: true, layout: 'double' }, series: null, defaults: { rtl: false } }
    open()
    await waitFor(() => expect(status()).toBe('Page 1 of 6, panel 1 of 2'))
    await press('ArrowRight')
    expect(status()).toBe('Page 1 of 6, panel 2 of 2')
    await press('ArrowRight')
    expect(status()).toBeNull()
    expect(shown()).toEqual(['Page 2 of 6'])
    await press('ArrowRight')
    await waitFor(() => expect(status()).toBe('Page 3 of 6, panel 1 of 2'))
    await press('ArrowLeft')
    expect(shown()).toEqual(['Page 2 of 6'])
    // Going back lands on the last panel, as if reading backwards.
    await press('ArrowLeft')
    expect(status()).toBe('Page 1 of 6, panel 2 of 2')
  })

  it('is switched with a key, kept for the book, and leaves the layout as it was', async () => {
    view = { book: { layout: 'double' }, series: null, defaults: { rtl: false } }
    open()
    await pageUp('Page 1 of 6')
    await press('p')
    await waitFor(() => expect(status()).toBe('Page 1 of 6, panel 1 of 2'))
    expect(saves()).toEqual([{ scope: 'book', view: { panels: true } }])
    await press('p')
    expect(shown()).toEqual(['Page 1 of 6', 'Page 2 of 6'])
  })
})

describe('next and previous issue', () => {
  const around = (path: string) =>
    path.startsWith('/api/v2/holdings/h1/neighbours')
      ? { list: path.includes('list=') ? { id: 'a1', name: 'Crossover' } : null, previous: null, next: { workId: 'w2', holdingId: 'h2', title: 'Harbour 2', position: '2' } }
      : undefined
  const turn = () => fireEvent.keyDown(document.body, { key: 'ArrowRight' })

  it('says what is next at the last page, and opens it on the turn after', async () => {
    pageCount = 2
    extra = (_m, path) => around(path)
    open()
    await pageUp('Page 1 of 2')
    await waitFor(() => expect(calls.some((c) => c.path.includes('/neighbours'))).toBe(true))
    turn()
    expect(screen.queryByText('Next: Harbour 2')).toBeNull()
    turn()
    await screen.findByText('Next: Harbour 2')
    expect(window.location.hash).toBe('')
    // Turning back only puts the offer away.
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(screen.queryByText('Next: Harbour 2')).toBeNull()
    expect(shown()).toEqual(['Page 2 of 2'])
    turn()
    turn()
    expect(window.location.hash).toBe('#/read/w2/h2/on')
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v2/progress' && (c.body as { finished: boolean }).finished)).toBe(true))
  })

  it('keeps to the reading list it was opened from', async () => {
    extra = (_m, path) => around(path)
    open({ list: 'a1' })
    await pageUp('Page 1 of 6')
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v2/holdings/h1/neighbours?list=a1')).toBe(true))
    await new Promise((r) => setTimeout(r))
    fireEvent.keyDown(document.body, { key: ']' })
    expect(window.location.hash).toBe('#/read/w2/h2/list/a1/on')
  })

  it('tells the two ways of arriving apart in the address', () => {
    expect(parseRoute('#/read/w/h/list/a/end')).toEqual({ name: 'read', workId: 'w', holdingId: 'h', list: 'a', end: true })
    expect(parseRoute(href.issue('w', 'h', { on: true }))).toEqual({ name: 'read', workId: 'w', holdingId: 'h', on: true })
    expect(parseRoute('#/read/w/h/read-along')).toEqual({ name: 'read', workId: 'w', holdingId: 'h', readAlong: true })
  })

  it('saves nothing for a book turned back into until a page is turned', async () => {
    open({ end: true, start: { locator: null, fraction: 1 } })
    await pageUp('Page 6 of 6')
    cleanup()
    await new Promise((r) => setTimeout(r))
    expect(calls.filter((c) => c.path === '/api/v2/progress')).toEqual([])
  })
})

describe('moving about and bookmarks', () => {
  const slider = () => screen.getByLabelText('Go to page') as HTMLInputElement
  const slide = (to: number) => fireEvent.change(slider(), { target: { value: String(to) } })

  it('moves only when the bar is let go, and offers the way back after a long jump', async () => {
    pageCount = 20
    open()
    await pageUp('Page 1 of 20')
    fireEvent.input(slider(), { target: { value: '9' } })
    expect(shown()).toEqual(['Page 1 of 20'])
    expect(document.querySelector('.comic-bubble')?.textContent).toBe('Page 9 of 20')
    fireEvent(slider(), new Event('change'))
    expect(shown()).toEqual(['Page 9 of 20'])
    fireEvent.click(screen.getByRole('button', { name: 'Back to page 1' }))
    expect(shown()).toEqual(['Page 1 of 20'])
    expect(screen.queryByRole('button', { name: /Back to page/ })).toBeNull()
  })

  it('drops the way back once a few pages are read, and offers none for a short hop', async () => {
    pageCount = 20
    open()
    await pageUp('Page 1 of 20')
    slide(3)
    fireEvent(slider(), new Event('change'))
    expect(screen.queryByRole('button', { name: /Back to page/ })).toBeNull()
    fireEvent.keyDown(document.body, { key: 'End' })
    screen.getByRole('button', { name: 'Back to page 3' })
    for (let i = 0; i < 3; i++) fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(screen.queryByRole('button', { name: /Back to page/ })).toBeNull()
  })

  it('leaves the arrow keys to the page bar in a right-to-left book', async () => {
    view = { book: null, series: null, defaults: { rtl: true } }
    open()
    await pageUp('Page 1 of 6')
    fireEvent.keyDown(slider(), { key: 'ArrowLeft' })
    expect(shown()).toEqual(['Page 1 of 6'])
    expect(slider().getAttribute('dir')).toBe('rtl')
  })

  it('bookmarks the page with a note, and opens it again', async () => {
    const made = { id: 'b1', workId: 'w1', holdingId: 'h1', kind: 'bookmark', locator: 'page:2', note: null }
    extra = (method, path) => {
      if (path.startsWith('/api/v2/annotations?')) return { annotations: [{ ...made, id: 'b0', locator: 'page:5' }, { ...made, id: 'far', holdingId: 'h9', locator: 'page:6' }] }
      if (method === 'POST' && path === '/api/v2/annotations') return made
      if (method === 'PATCH') return made
    }
    open()
    await pageUp('Page 1 of 6')
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    fireEvent.keyDown(document.body, { key: 'b' })
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.path === '/api/v2/annotations')?.body).toMatchObject({ kind: 'bookmark', locator: 'page:2', holdingId: 'h1', workId: 'w1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Bookmarks' }))
    await screen.findByRole('button', { name: 'Remove the bookmark' })
    // A bookmark in another copy of the book is not listed here.
    expect(screen.queryByRole('button', { name: 'Page 6' })).toBeNull()
    const note = screen.getByLabelText('Note for page 2')
    fireEvent.change(note, { target: { value: 'The storm' } })
    fireEvent.blur(note)
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ note: 'The storm' }))
    fireEvent.click(screen.getByRole('button', { name: 'Page 5' }))
    expect(shown()).toEqual(['Page 5 of 6'])
  })
})

describe('long strip', () => {
  beforeEach(() => {
    view = { book: { layout: 'webtoon' }, series: null, defaults: { rtl: false } }
    Element.prototype.scrollBy = vi.fn()
  })
  const strip = () => document.querySelector('.strip') as HTMLElement
  const size = (top: number) => Object.defineProperties(strip(), { clientHeight: { configurable: true, value: 1000 }, scrollHeight: { configurable: true, value: 5000 }, scrollTop: { configurable: true, value: top } })

  it('moves most of a screen by tap or key, and offers the next issue at the bottom', async () => {
    extra = (_m, path) => (path.includes('/neighbours') ? { list: null, previous: null, next: { workId: 'w2', holdingId: 'h2', title: 'Harbour 2', position: '2' } } : undefined)
    open()
    await pageUp('Page 1 of 6')
    await screen.findByRole('button', { name: 'Next: Harbour 2' })
    size(0)
    fireEvent.click(screen.getByRole('button', { name: 'Scroll down' }))
    expect(strip().scrollBy).toHaveBeenLastCalledWith({ top: 850, behavior: 'smooth' })
    fireEvent.keyDown(document.body, { key: 'PageUp' })
    expect(window.location.hash).toBe('')
    size(4000)
    fireEvent.keyDown(document.body, { key: ' ' })
    screen.getByText('Turn the page again to open it.')
    fireEvent.keyDown(document.body, { key: ' ' })
    expect(window.location.hash).toBe('#/read/w2/h2/on')
  })

  it('saves a new page width once, when the slider is let go', async () => {
    open()
    await pageUp('Page 1 of 6')
    fireEvent.click(screen.getByRole('button', { name: 'Reading settings' }))
    const slider = screen.getByLabelText(/Page width/)
    fireEvent.input(slider, { target: { value: '40' } })
    expect(strip().style.getPropertyValue('--strip-width')).toBe('40%')
    expect(saves()).toEqual([])
    fireEvent(slider, new Event('change'))
    await waitFor(() => expect(saves()).toEqual([{ scope: 'book', view: { width: 40 } }]))
  })
})

describe('closing near the end', () => {
  const finished = () => calls.filter((c) => c.path === '/api/v2/progress' && (c.body as { finished: boolean }).finished)
  async function closeAt(page: number) {
    pageCount = 20
    open({ start: { locator: `page:${page}`, fraction: 0 } })
    await pageUp(`Page ${page} of 20`)
    cleanup()
    await new Promise((r) => setTimeout(r, 20))
  }

  it('counts the book as finished with a few pages left', async () => {
    await closeAt(18)
    await waitFor(() => expect(finished()).toHaveLength(1))
  })

  it('does not before the last tenth, or when the person has switched it off', async () => {
    await closeAt(17)
    expect(finished()).toEqual([])
    setReaderPrefs({ comicNearEnd: false })
    await closeAt(19)
    expect(finished()).toEqual([])
    setReaderPrefs({ comicNearEnd: true })
  })
})

describe('fit, zoom and rotate', () => {
  const spread = () => document.querySelector('.spread') as HTMLElement
  const key = (k: string, init: object = {}) => fireEvent.keyDown(document.body, { key: k, ...init })

  it('works out page sizes for each fit', () => {
    const box = { width: 1000, height: 800 }
    const page = [{ width: 500, height: 1000 }]
    expect(pageSizes(page, 'screen', box, 1)).toEqual([{ width: 400, height: 800 }])
    expect(pageSizes(page, 'width', box, 1)).toEqual([{ width: 1000, height: 2000 }])
    expect(pageSizes(page, 'height', box, 2)).toEqual([{ width: 800, height: 1600 }])
    expect(pageSizes(page, 'original', box, 1)).toEqual(page)
    // Two pages share the width, and a small page is not blown up to fit the screen.
    expect(pageSizes([...page, ...page], 'width', box, 1)[0].width).toBe(500)
    expect(pageSizes([{ width: 100, height: 100 }], 'screen', box, 1)).toEqual([{ width: 100, height: 100 }])
  })

  it('zooms with keys and with Ctrl and the wheel, within limits', async () => {
    open()
    await pageUp('Page 1 of 6')
    key('+')
    expect(spread().dataset.zoom).toBe('1.25')
    key('0')
    fireEvent.wheel(spread(), { deltaY: -100 })
    expect(spread().dataset.zoom).toBe('1.00')
    fireEvent.wheel(spread(), { deltaY: -3000, ctrlKey: true })
    expect(spread().dataset.zoom).toBe('5.00')
    // The browser's own zoom keys are left alone.
    key('-', { ctrlKey: true })
    expect(spread().dataset.zoom).toBe('5.00')
  })

  it('moves down a tall page before turning it', async () => {
    Element.prototype.scrollBy = vi.fn()
    open()
    await pageUp('Page 1 of 6')
    Object.defineProperties(spread(), { clientHeight: { value: 1000 }, scrollHeight: { value: 2000 } })
    key('ArrowRight')
    expect(spread().scrollBy).toHaveBeenCalledWith({ top: 900 })
    expect(shown()).toEqual(['Page 1 of 6'])
  })

  it('remembers the fit and the pages turned', async () => {
    open()
    await pageUp('Page 1 of 6')
    fireEvent.click(screen.getByRole('button', { name: 'Reading settings' }))
    fireEvent.click(screen.getByLabelText('Fit width'))
    key('r')
    expect(screen.getByAltText('Page 1 of 6').style.transform).toBe('rotate(90deg)')
    await waitFor(() => expect(saves()).toEqual([{ scope: 'book', view: { fit: 'width' } }, { scope: 'book', view: { rotate: { '0': 90 } } }]))
    key('r')
    key('r')
    key('r')
    expect(screen.getByAltText('Page 1 of 6').style.transform).toBe('')
  })
})

describe('large comics', () => {
  const big = { ...file, size: 200 * 1024 * 1024 }
  const src = () => (document.querySelector('.spread img') as HTMLImageElement).getAttribute('src')
  const wholeFile = () => calls.filter((c) => c.path === '/api/v2/files/f1')

  it('are read a page at a time, with a few fetched ahead', async () => {
    const asked: string[] = []
    vi.stubGlobal(
      'Image',
      class {
        set src(url: string) {
          asked.push(url)
        }
      }
    )
    extra = (_m, path) => (path === '/api/v2/files/f1/pages' ? { count: 30 } : undefined)
    open({ file: big })
    await pageUp('Page 1 of 30')
    expect(src()).toMatch(/\/api\/v2\/files\/f1\/pages\/0$/)
    await waitFor(() => expect(asked.map((u) => u.split('/').pop())).toEqual(['1', '2', '3', '4']))
    expect(wholeFile()).toEqual([])
  })

  it('are downloaded whole when the server cannot page them, or a page will not load', async () => {
    open({ file: big })
    await pageUp('Page 1 of 6')
    expect(src()).toMatch(/^blob:/)
    cleanup()
    calls = []
    extra = (_m, path) => (path === '/api/v2/files/f1/pages' ? { count: 6 } : undefined)
    open({ file: big })
    await pageUp('Page 1 of 6')
    fireEvent.error(document.querySelector('.spread img')!)
    await waitFor(() => expect(src()).toMatch(/^blob:/))
    expect(wholeFile()).toHaveLength(1)
  })

  it('use the copy saved for offline reading', async () => {
    const hit = () => new Response(cbz(3) as BlobPart)
    vi.stubGlobal('caches', { open: async () => ({ match: async () => hit() }) })
    open({ file: big })
    await pageUp('Page 1 of 3')
    expect(calls.some((c) => c.path.includes('/pages'))).toBe(false)
  })
})
