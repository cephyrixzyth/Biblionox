import { ApiError, type Annotation, type AnnotationInput, type BiblionoxClient } from '@biblionox/api-client'
import { within } from '../src/downloads'
import { flushMarks, isWaiting, keptMarks, listMarks, patchMark, pendingMarks, putMark, removeMark } from '../src/marks'

/** A server that can be cut off: it keeps what it was sent, replacing by key the way the real one does. */
function fakeServer() {
  const state = { online: true, rows: [] as (Annotation & { externalKey?: string })[], n: 0 }
  const up = () => {
    if (!state.online) throw new Error('Network request failed')
  }
  const client = {
    annotations: jest.fn(async (workId: string) => (up(), { annotations: state.rows.filter((r) => r.workId === workId).map(({ externalKey: _, ...a }) => a) })),
    addAnnotation: jest.fn(async (input: AnnotationInput) => {
      up()
      if (input.workId === 'gone') throw new ApiError(400, 'Work not found')
      const earlier = state.rows.find((r) => input.externalKey && r.externalKey === input.externalKey)
      const row = { id: earlier?.id ?? `srv-${++state.n}`, holdingId: null, text: null, note: null, color: null, createdAt: '', updatedAt: '', ...input }
      state.rows = [...state.rows.filter((r) => r.id !== row.id), row]
      return row
    }),
    updateAnnotation: jest.fn(async (id: string, patch: Partial<Annotation>) => {
      up()
      state.rows = state.rows.map((r) => (r.id === id ? { ...r, ...patch } : r))
    }),
    deleteAnnotation: jest.fn(async (id: string) => {
      up()
      state.rows = state.rows.filter((r) => r.id !== id)
    })
  } as unknown as BiblionoxClient
  return { client, state }
}

const highlight = (workId: string, text: string): AnnotationInput => ({ workId, holdingId: 'h1', locator: 'epubcfi(/6/4)', kind: 'highlight', text })
const stroke = { color: '#1f1f1f', width: 2, tool: 'pen' as const, points: [0, 0, 5, 5] }

describe('marks made in the phone reader', () => {
  it('saves straight away when the server answers', async () => {
    const { client, state } = fakeServer()
    const a = await putMark(client, highlight('w1', 'Online'))
    expect(isWaiting(a)).toBe(false)
    expect(state.rows).toHaveLength(1)
    expect(pendingMarks()).toBe(0)
  })

  it('keeps a highlight made offline, shows it, and sends it once when the connection is back', async () => {
    const { client, state } = fakeServer()
    state.online = false
    const a = await putMark(client, highlight('w2', 'Made on a train'))
    expect(isWaiting(a)).toBe(true)
    expect(pendingMarks()).toBe(1)
    // Reopening the book offline still shows it.
    expect((await listMarks(client, 'w2')).map((m) => m.text)).toEqual(['Made on a train'])
    // A note added and a second highlight removed before the connection returns never trouble the server.
    await patchMark(client, a, { note: 'Remember' })
    const second = await putMark(client, highlight('w2', 'Second thoughts'))
    await removeMark(client, second)
    state.online = true
    await flushMarks(client)
    await flushMarks(client)
    expect(pendingMarks()).toBe(0)
    expect(state.rows.filter((r) => r.workId === 'w2')).toMatchObject([{ text: 'Made on a train', note: 'Remember' }])
    // The screen still holds the waiting copy; changing it now reaches the saved one.
    await patchMark(client, a, { note: 'Changed later' })
    expect(state.rows.find((r) => r.workId === 'w2')?.note).toBe('Changed later')
    await removeMark(client, a)
    expect(state.rows.filter((r) => r.workId === 'w2')).toEqual([])
  })

  it("keeps only the newest copy of a page's drawing while it waits, and shows it in place of the server's", async () => {
    const { client, state } = fakeServer()
    const ink = (strokes: (typeof stroke)[]): AnnotationInput => ({ workId: 'w3', holdingId: 'h1', locator: 'page:2', kind: 'drawing', externalKey: 'ink:h1:2', data: { strokes } })
    await putMark(client, ink([stroke]))
    await listMarks(client, 'w3')
    state.online = false
    await putMark(client, ink([stroke, stroke]))
    await putMark(client, ink([stroke, stroke, stroke]))
    expect(pendingMarks()).toBe(1)
    const offline = await listMarks(client, 'w3')
    expect(offline).toHaveLength(1)
    expect(offline[0].data?.strokes).toHaveLength(3)
    state.online = true
    const back = await listMarks(client, 'w3')
    expect(back).toHaveLength(1)
    expect(back[0].data?.strokes).toHaveLength(3)
    expect(isWaiting(back[0])).toBe(false)
  })

  it('changes and deletions of saved marks made offline go out later, in order', async () => {
    const { client, state } = fakeServer()
    const a = await putMark(client, highlight('w4', 'Kept'))
    const b = await putMark(client, highlight('w4', 'Dropped'))
    await listMarks(client, 'w4')
    state.online = false
    await patchMark(client, a, { note: 'Offline note' })
    await removeMark(client, b)
    expect((await listMarks(client, 'w4')).map((m) => [m.text, m.note])).toEqual([['Kept', 'Offline note']])
    state.online = true
    await flushMarks(client)
    expect(state.rows.filter((r) => r.workId === 'w4')).toMatchObject([{ text: 'Kept', note: 'Offline note' }])
  })

  it('drops a waiting mark the server refuses for good, and sends the rest', async () => {
    const { client, state } = fakeServer()
    state.online = false
    await putMark(client, highlight('gone', 'For a deleted book'))
    await putMark(client, highlight('w5', 'Fine'))
    state.online = true
    await flushMarks(client)
    expect(pendingMarks()).toBe(0)
    expect(state.rows.filter((r) => r.workId === 'w5')).toHaveLength(1)
  })

  it('opens with the marks it has when the server never answers', async () => {
    const { client } = fakeServer()
    await putMark(client, highlight('w9', 'Kept'))
    await listMarks(client, 'w9')
    ;(client.annotations as jest.Mock).mockReturnValue(new Promise(() => undefined))
    await expect(within(20, listMarks(client, 'w9'))).rejects.toThrow('No answer in time')
    expect(keptMarks('w9').map((m) => m.text)).toEqual(['Kept'])
  })
})
