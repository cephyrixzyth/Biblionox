import { BiblionoxClient, type Annotation, type BookGuideInfo, type SocialComment, type WorkDetail } from '@biblionox/api-client'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { render } from '@testing-library/react-native'
import { fileForMark, sortMarks } from '../src/MarksList'
import { appPathFor, featurePath } from '../src/links'
import { GuidePanel } from '../src/reader/GuidePanel'

const book = { id: 'w1', title: 'The Keeper', authors: ['Ada Example'], coverUrl: '/api/v2/works/w1/cover' }
const mark = (id: string, more: Partial<Annotation>): Annotation => ({ id, workId: 'w1', holdingId: 'h2', locator: 'epubcfi(/6/4!/4/2)', kind: 'highlight', text: null, note: null, color: null, createdAt: '2026-03-01T10:00:00.000Z', updatedAt: '2026-03-01T10:00:00.000Z', ...more })

const file = (id: string, format: string, mime: string) => ({ id, name: `book.${format}`, format, mime, size: 1, trackIndex: null, durationSec: null, chapters: null, url: `/f/${id}` })
const holding = (id: string, files: ReturnType<typeof file>[]) => ({ id, kind: 'local', libraryId: 'l1', store: null, room: null, shelf: null, files })
const edition = (id: string, holdings: ReturnType<typeof holding>[]) => ({ id, format: 'ebook', language: 'en', publisher: null, releaseDate: null, isbn: null, durationSec: null, contributors: [], holdings })
const work = {
  id: 'w1',
  title: 'The Keeper',
  subtitle: null,
  sortTitle: null,
  language: 'en',
  contributors: [],
  series: [],
  formats: ['ebook'],
  addedAt: '2026-01-01T00:00:00Z',
  description: null,
  progress: {},
  editions: [edition('e1', [holding('h1', [file('p1', 'pdf', 'application/pdf')])]), edition('e2', [holding('h2', [file('b1', 'epub', 'application/epub+zip')])])]
} as unknown as WorkDetail

/** A server stand-in that records what it was sent and answers from `state`. */
function server() {
  const state = {
    enabled: true,
    share: false,
    comments: [{ id: 'c1', userId: 'u2', username: 'grace', mine: false, text: 'What an ending.', at: '2026-03-05T01:00:00.000Z', editedAt: null, replyTo: null, canRemove: false }] as SocialComment[],
    audioGuide: { configured: true, available: false, reason: 'estimate' } as BookGuideInfo,
    guide: { configured: true, available: true, state: 'none' } as BookGuideInfo,
    marks: [
      mark('m1', { text: 'The lamp was lit at dusk.', note: 'Every night?' }),
      mark('m2', { holdingId: 'h1', locator: 'page:7', kind: 'note', note: 'Check this figure', createdAt: '2026-03-03T10:00:00.000Z' }),
      mark('m3', { holdingId: 'h1', locator: 'page:2', kind: 'drawing', data: { strokes: [] }, createdAt: '2026-03-04T10:00:00.000Z' }),
      mark('m4', { kind: 'bookmark', text: 'Chapter Two', createdAt: '2026-03-02T10:00:00.000Z' })
    ],
    groups: [
      {
        id: 'g1',
        name: 'Storm club',
        work: book,
        createdAt: '2026-03-01T00:00:00.000Z',
        mine: false,
        joined: false,
        notes: 2,
        members: [
          { userId: 'u2', username: 'grace', me: false, joined: true, fraction: 0.4, finished: false },
          { userId: 'u1', username: 'ada', me: true, joined: false, fraction: null, finished: false }
        ]
      }
    ]
  }
  const calls: { method: string; path: string; query: string; body: Record<string, unknown> | null }[] = []
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const { pathname: path, search } = new URL(String(url))
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : null
    calls.push({ method, path, query: search, body })
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
    if (path === '/api/v2/social' && method === 'PATCH') return json({ enabled: true, share: (state.share = body.share) })
    if (path === '/api/v2/social') return json({ enabled: state.enabled, share: state.share })
    if (path === '/api/v2/social/people') return json({ people: [{ id: 'u2', username: 'grace' }] })
    if (path === '/api/v2/social/feed')
      return json({
        items: [
          { id: 'finished:1', likes: 1, liked: false, likedBy: ['joan'], comments: state.comments.length, kind: 'finished', at: '2026-03-05T00:00:00.000Z', userId: 'u2', username: 'grace', mine: false, work: book },
          { id: 'review:1', likes: 0, liked: false, likedBy: [], comments: 0, kind: 'reviewed', at: '2026-03-04T00:00:00.000Z', userId: 'u2', username: 'grace', mine: false, work: book, rating: 4.5, review: 'The keeper did it.', reviewSpoilers: true },
          { id: 'achievements:1', likes: 0, liked: false, likedBy: [], comments: 0, kind: 'achievements', at: '2026-03-03T00:00:00.000Z', userId: 'u1', username: 'ada', mine: true, achievements: ['books-5', 'night-owl'] }
        ],
        next: null
      })
    if (path === '/api/v2/social/recommendations' && method === 'POST') return json({ sent: 1 }, 201)
    if (path === '/api/v2/social/recommendations') return json({ received: [{ id: 'r1', username: 'grace', note: 'You will love the storm.', at: '2026-03-02T00:00:00.000Z', work: book }], sent: [] })
    if (path === '/api/v2/social/together/g1/join') {
      state.groups[0].joined = true
      state.groups[0].members[1].joined = true
      return json({ ...state.groups[0], place: { fraction: 0.1, finished: false }, notes: [] })
    }
    if (path === '/api/v2/social/together/g1/notes') return json({ id: 'n9' }, 201)
    if (path === '/api/v2/social/together/g1')
      return json({
        ...state.groups[0],
        place: { fraction: 0.1, finished: false },
        notes: [
          { id: 'n1', username: 'grace', mine: false, fraction: 0.05, at: '2026-03-02T00:00:00.000Z', locked: false, text: 'What a first page.' },
          { id: 'n2', username: 'grace', mine: false, fraction: 0.4, at: '2026-03-03T00:00:00.000Z', locked: true, text: null }
        ]
      })
    if (path === '/api/v2/social/together') return json({ groups: state.groups })
    if (path === '/api/v2/achievements')
      return json({
        achievements: [
          { key: 'books-1', metric: 'books', target: 1, progress: 1, earnedAt: '2026-02-01T00:00:00.000Z' },
          { key: 'books-5', metric: 'books', target: 5, progress: 3, earnedAt: null },
          { key: 'books-10', metric: 'books', target: 10, progress: 3, earnedAt: null },
          { key: 'night-owl', metric: 'night', target: 1, progress: 1, earnedAt: '2026-03-01T00:00:00.000Z' }
        ],
        fresh: ['night-owl']
      })
    if (path === '/api/v2/social/feed/finished%3A1/like') return json({ likes: 2, liked: true, likedBy: ['joan'], comments: state.comments.length })
    if (path === '/api/v2/social/feed/finished%3A1/comments') {
      if (method === 'GET') return json({ comments: state.comments })
      const made = { id: 'c2', userId: 'u1', username: 'ada', mine: true, text: String(body.text), at: '2026-03-06T00:00:00.000Z', editedAt: null, replyTo: body.replyTo === 'c1' ? { id: 'c1', username: 'grace', mine: false } : null, canRemove: true }
      state.comments.push(made)
      return json(made, 201)
    }
    if (path === '/api/v2/social/comments/c2') {
      if (method === 'DELETE') {
        state.comments = state.comments.filter((c) => c.id !== 'c2')
        return new Response(null, { status: 204 })
      }
      return json({ ...state.comments[1], text: body.text, editedAt: '2026-03-06T01:00:00.000Z' })
    }
    if (path === '/api/v2/holdings/h9/guide') return json(search.includes('estimate=1') ? { configured: true, available: true, state: 'none', exact: false } : state.audioGuide)
    if (path === '/api/v2/files/b1/guide') {
      if (method === 'POST') state.guide = { configured: true, available: true, state: 'ready', covers: { chapter: 'Chapter Two', fraction: 0.31 }, recap: { story: 'A keeper minds a lamp.', recent: [{ chapter: 'Chapter Two', summary: 'The storm arrives.' }] }, entries: [{ name: 'Mara', kind: 'character', aliases: ['the keeper'], notes: [{ chapter: 'Chapter One', note: 'Keeps the light.' }], earlierNotes: 0 }] }
      return json(state.guide)
    }
    if (path === '/api/v2/annotations') return json({ annotations: state.marks })
    if (path.startsWith('/api/v2/annotations/')) {
      const id = path.split('/').pop()!
      if (method === 'DELETE') state.marks = state.marks.filter((m) => m.id !== id)
      else state.marks = state.marks.map((m) => (m.id === id ? { ...m, ...body } : m))
      return json(state.marks.find((m) => m.id === id) ?? {})
    }
    if (path === '/api/v2/works/w1') return json(work)
    return json({})
  }) as unknown as typeof fetch
  return { client: new BiblionoxClient('http://nas.local', 'tok', fetchImpl), calls, state }
}

let mockClient: BiblionoxClient
let mockUser: { id: string; username: string; role: string; kidsMode?: boolean }
jest.mock('../src/session', () => ({ ...jest.requireActual('../src/session'), useSession: () => ({ client: mockClient, user: mockUser }) }))

/* eslint-disable @typescript-eslint/no-require-imports */
const routes = () => ({
  community: require('../app/community').default,
  achievements: require('../app/achievements').default,
  'marks/[workId]': require('../app/marks/[workId]').default,
  'book/[id]': () => null,
  'reader/[fileId]': () => null
})

let srv: ReturnType<typeof server>
beforeEach(() => {
  srv = server()
  mockClient = srv.client
  mockUser = { id: 'u1', username: 'ada', role: 'user' }
})

describe('community', () => {
  it('shows activity, keeps a spoiler review shut, and turns sharing on', async () => {
    await renderRouter(routes(), { initialUrl: '/community' })
    expect(await screen.findByText('grace finished')).toBeTruthy()
    expect(screen.getByText('You earned 2 achievements')).toBeTruthy()
    expect(screen.getByText('5 books finished')).toBeTruthy()
    expect(screen.getByLabelText('4.5 of 5 stars')).toBeTruthy()
    expect(screen.queryByText('The keeper did it.')).toBeNull()
    await fireEvent.press(screen.getByText('Review with spoilers'))
    expect(screen.getByText('The keeper did it.')).toBeTruthy()

    await fireEvent(screen.getByTestId('social-share'), 'valueChange', true)
    await waitFor(() => expect(srv.calls.some((c) => c.method === 'PATCH' && c.path === '/api/v2/social' && c.body?.share === true)).toBe(true))
  })

  it('likes a line, and adds, changes and removes a comment', async () => {
    await renderRouter(routes(), { initialUrl: '/community' })
    await fireEvent.press(await screen.findByTestId('like-finished:1'))
    expect(await screen.findByText('2 likes')).toBeTruthy()
    await fireEvent.press(screen.getByTestId('comments-finished:1'))
    expect(await screen.findByText('What an ending.')).toBeTruthy()
    expect(screen.queryByTestId('comment-edit-c1')).toBeNull()
    await fireEvent.press(screen.getByTestId('comment-reply-c1'))
    await fireEvent.changeText(screen.getByLabelText('Your answer to grace'), 'Agred.')
    await fireEvent.press(screen.getByTestId('comment-send'))
    await fireEvent.press(await screen.findByTestId('comment-edit-c2'))
    expect(screen.getByText(/You answered grace/)).toBeTruthy()
    await fireEvent.changeText(screen.getByTestId('comment-edit'), 'Agreed.')
    await fireEvent.press(screen.getByTestId('comment-save'))
    expect(await screen.findByText('Agreed.')).toBeTruthy()
    expect(screen.getByText(/· edited/)).toBeTruthy()
    await fireEvent.press(screen.getByTestId('comment-remove-c2'))
    await waitFor(() => expect(screen.queryByText('Agreed.')).toBeNull())
    expect(screen.getByText('1 comment')).toBeTruthy()
  })

  it('lists recommendations and joins a shared read, where notes ahead stay locked', async () => {
    await renderRouter(routes(), { initialUrl: '/community' })
    await fireEvent.press(await screen.findByTestId('segment-recommended'))
    expect(await screen.findByText('You will love the storm.')).toBeTruthy()
    expect(screen.getByText(/From grace/)).toBeTruthy()

    await fireEvent.press(screen.getByTestId('segment-together'))
    expect(await screen.findByText('Storm club')).toBeTruthy()
    expect(screen.getByText('Invited')).toBeTruthy()
    await fireEvent.press(screen.getByTestId('group-join-g1'))
    await fireEvent.press(await screen.findByTestId('group-open-g1'))
    expect(await screen.findByText('What a first page.')).toBeTruthy()
    expect(screen.getByText('grace left a note at 40%. Read that far to open it.')).toBeTruthy()

    await fireEvent.changeText(screen.getByTestId('group-note-g1'), ' Cold start. ')
    await fireEvent.press(screen.getByText('Add a note at 10%'))
    await waitFor(() => expect(srv.calls.find((c) => c.path === '/api/v2/social/together/g1/notes')?.body).toEqual({ text: 'Cold start.' }))
  })

  it('says so when sharing is off, and shows a child only what was recommended', async () => {
    srv.state.enabled = false
    const first = await renderRouter(routes(), { initialUrl: '/community' })
    expect(await screen.findByTestId('social-off')).toBeTruthy()
    expect(screen.queryByTestId('social-share')).toBeNull()
    await first.unmount()

    srv.state.enabled = true
    mockUser = { id: 'u1', username: 'ada', role: 'user', kidsMode: true }
    await renderRouter(routes(), { initialUrl: '/community' })
    expect(await screen.findByText('You will love the storm.')).toBeTruthy()
    expect(screen.queryByTestId('social-share')).toBeNull()
    expect(srv.calls.some((c) => c.path === '/api/v2/social/feed')).toBe(false)
  })

  it('opens from a notification link and from the assistant', () => {
    expect(appPathFor('#/community')).toBe('/community')
    expect(appPathFor('#/achievements')).toBe('/achievements')
    expect(featurePath('achievements')).toBe('/achievements')
    expect(featurePath('reading together')).toBe('/community')
  })
})

describe('achievements', () => {
  it('shows what is earned and only the next rung of each ladder', async () => {
    await renderRouter(routes(), { initialUrl: '/achievements' })
    expect(await screen.findByText('2 of 4 earned')).toBeTruthy()
    expect(screen.getByText('First book finished')).toBeTruthy()
    expect(screen.getByText('Read after midnight · New')).toBeTruthy()
    expect(screen.getByText('5 books finished')).toBeTruthy()
    expect(screen.getByText('3 of 5')).toBeTruthy()
    expect(screen.queryByText('10 books finished')).toBeNull()
    expect(srv.calls.find((c) => c.path === '/api/v2/achievements')?.query).toMatch(/^\?tz=/)
  })
})

describe('story so far', () => {
  it('writes nothing until asked, then asks for the recap up to the exact place', async () => {
    await render(<GuidePanel source={{ fileId: 'b1', place: { href: 'ch2.xhtml', within: 0.25, fraction: 0.31 } }} />)
    expect(await screen.findByText('Write the recap')).toBeTruthy()
    expect(srv.calls.filter((c) => c.method === 'POST')).toEqual([])
    expect(srv.calls[0].query).toBe('?href=ch2.xhtml&within=0.25&fraction=0.31')

    await fireEvent.press(screen.getByTestId('guide-start'))
    expect(await screen.findByText('A keeper minds a lamp.')).toBeTruthy()
    expect(srv.calls.find((c) => c.method === 'POST')?.body).toEqual({ href: 'ch2.xhtml', within: 0.25, fraction: 0.31 })
    expect(screen.getByText(/Covers the book up to Chapter Two \(about 31%\)/)).toBeTruthy()

    await fireEvent.press(screen.getByTestId('segment-guide'))
    expect(screen.getByText('Mara')).toBeTruthy()
    await fireEvent.press(screen.getByText('Mara'))
    expect(screen.getByText('Also called: the keeper')).toBeTruthy()
    await fireEvent.changeText(screen.getByTestId('guide-find'), 'nobody')
    expect(screen.getByText('Nothing noted yet.')).toBeTruthy()
  })

  it('says when the server has no recaps set up', async () => {
    srv.state.guide = { configured: false, available: false }
    await render(<GuidePanel source={{ fileId: 'b1', place: { fraction: 0.5 } }} />)
    expect(await screen.findByText('Recaps are not set up on this server.')).toBeTruthy()
  })

  it('asks before estimating the place in an audiobook, and remembers the answer', async () => {
    const first = await render(<GuidePanel source={{ holdingId: 'h9', place: { position: 640 } }} />)
    await fireEvent.press(await screen.findByTestId('guide-estimate'))
    expect(await screen.findByTestId('guide-start')).toBeTruthy()
    expect(srv.calls.map((c) => c.query)).toEqual(['?position=640', '?position=640&estimate=1'])
    await first.unmount()
    await render(<GuidePanel source={{ holdingId: 'h9', place: { position: 700 } }} />)
    expect(await screen.findByTestId('guide-start')).toBeTruthy()
    expect(srv.calls.at(-1)?.query).toBe('?position=700&estimate=1')
  })
})

describe("a book's notes and marks", () => {
  it('puts pages in order and finds the file a mark opens in', () => {
    expect(sortMarks(srv.state.marks).map((m) => m.id)).toEqual(['m3', 'm2', 'm1', 'm4'])
    expect(fileForMark(work, srv.state.marks[1])).toMatchObject({ fileId: 'p1', holding: { id: 'h1' } })
    expect(fileForMark(work, srv.state.marks[0])).toMatchObject({ fileId: 'b1' })
    // Made on the web with no copy named: the first copy whose places are of the same kind.
    expect(fileForMark(work, mark('x', { holdingId: null, locator: 'page:3' }))).toMatchObject({ fileId: 'p1' })
    // A page number can't be opened in the EPUB.
    expect(fileForMark(work, mark('y', { holdingId: 'h2', locator: 'page:3' }))).toBeNull()
  })

  it('lists them, filters by kind, changes a note and removes one', async () => {
    await renderRouter(routes(), { initialUrl: '/marks/w1' })
    expect(await screen.findByText('The lamp was lit at dusk.')).toBeTruthy()
    expect(screen.getByText('4 marks')).toBeTruthy()
    expect(screen.getByText(/Drawing · Page 2/)).toBeTruthy()
    // A drawing and a bookmark have no words of the reader's own to change.
    expect(screen.queryByTestId('mark-edit-m3')).toBeNull()
    expect(screen.queryByTestId('mark-edit-m4')).toBeNull()

    await fireEvent.press(screen.getByTestId('segment-note'))
    expect(screen.getByText('1 mark')).toBeTruthy()
    expect(screen.queryByText('The lamp was lit at dusk.')).toBeNull()
    await fireEvent.press(screen.getByTestId('segment-all'))

    await fireEvent.press(screen.getByTestId('mark-edit-m1'))
    await fireEvent.changeText(screen.getByTestId('mark-note-text'), 'Every single night.')
    await fireEvent.press(screen.getByTestId('mark-note-save'))
    expect(await screen.findByText('Every single night.')).toBeTruthy()
    await waitFor(() => expect(srv.calls.find((c) => c.method === 'PATCH' && c.path === '/api/v2/annotations/m1')?.body).toEqual({ note: 'Every single night.' }))

    await fireEvent.press(screen.getByTestId('mark-remove-m2'))
    await waitFor(() => expect(screen.queryByText('Check this figure')).toBeNull())
    await waitFor(() => expect(srv.calls.some((c) => c.method === 'DELETE' && c.path === '/api/v2/annotations/m2')).toBe(true))
  })
})
