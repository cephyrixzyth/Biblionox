import { beforeEach, describe, expect, it } from 'vitest'
import type { Annotation, AnnotationInput, BiblionoxClient } from '@biblionox/api-client'
import { AnnotationStore } from '../src/lib/annotations'

const kept = new Map<string, string>()
globalThis.localStorage = {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
  clear: () => kept.clear(),
  key: () => null,
  length: 0
} as Storage

const drawing = (id: string): Annotation =>
  ({ id, workId: 'w', holdingId: 'h', locator: 'page:1', kind: 'drawing', text: null, note: null, color: null, data: { strokes: [1, 2, 3] }, createdAt: '', updatedAt: '' }) as unknown as Annotation

describe('notes kept in the browser while the server was out of reach', () => {
  beforeEach(() => kept.clear())

  it("lists a page's drawing once when it reached the server and was kept here too", async () => {
    // The save reached the server, but its answer was cut off by a reload, so a copy stayed here under the same key.
    kept.set('biblionox.annotations.w', JSON.stringify([{ ...drawing('local-1'), externalKey: 'ink:h:1' }]))
    const sent: AnnotationInput[] = []
    const client = {
      annotations: async () => ({ annotations: [drawing('server-1')] }),
      // The server saves a keyed drawing over the one it has, and answers with that same note.
      addAnnotation: async (input: AnnotationInput) => (sent.push(input), drawing('server-1'))
    } as unknown as BiblionoxClient
    const list = await new AnnotationStore(client, 'w').list()
    expect(sent.map((s) => s.externalKey)).toEqual(['ink:h:1'])
    expect(list.map((a) => a.id)).toEqual(['server-1'])
    expect(JSON.parse(kept.get('biblionox.annotations.w')!)).toEqual([])
  })
})
