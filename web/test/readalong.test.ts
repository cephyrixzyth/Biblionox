import type { FileInfo, ReadAlongMap } from '@biblionox/api-client'
import { describe, expect, it } from 'vitest'
import { buildTimeline } from '../src/player/timeline'
import { locateSentences } from '../src/readalong/locate'
import { placeSentences, sentenceAt } from '../src/readalong/timing'

const file = (id: string, trackIndex: number, durationSec: number): FileInfo => ({
  id,
  name: `${id}.mp3`,
  format: 'mp3',
  mime: 'audio/mpeg',
  size: 1,
  trackIndex,
  durationSec,
  chapters: null,
  url: `/api/v2/files/${id}`
})

const sentence = (id: string, track: number, start: number, end: number, text = id) => ({ id, href: 'c.xhtml', text, track, start, end, kind: 'matched' as const })

describe('read-along timing', () => {
  const data: ReadAlongMap = {
    id: 'ra',
    textFileId: 'text',
    audioHoldingId: 'h',
    audioFileIds: ['a', 'b'],
    map: { version: 1, language: 'en', tracks: [], chapters: [], sentences: [sentence('s1', 0, 0, 4), sentence('s2', 0, 4, 9), sentence('s3', 1, 0.5, 3), sentence('lost', 2, 0, 1)] }
  }

  it('places sentences on the whole-book timeline, track by track', () => {
    // Given out of order: the player sorts by track number.
    const list = placeSentences(data, buildTimeline([file('b', 2, 5), file('a', 1, 10)]))
    expect(list.map((s) => [s.id, s.t0, s.t1, s.index])).toEqual([
      ['s1', 0, 4, 0],
      ['s2', 4, 9, 1],
      ['s3', 10.5, 13, 2]
    ])
  })

  it('finds the sentence being spoken', () => {
    const list = placeSentences(data, buildTimeline([file('a', 1, 10), file('b', 2, 5)]))
    expect(sentenceAt(list, -1)).toBe(-1)
    expect(sentenceAt(list, 0)).toBe(0)
    expect(sentenceAt(list, 4)).toBe(1)
    // In the gap between tracks the last sentence stays lit.
    expect(sentenceAt(list, 10.2)).toBe(1)
    expect(sentenceAt(list, 99)).toBe(2)
  })
})

describe('finding sentences in a chapter', () => {
  it('maps sentences to ranges across inline markup, extra spaces and repeats', () => {
    const doc = new DOMParser().parseFromString(
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><style>p{}</style></head><body><h1>Chapter  One</h1><p>"Go," she said.   He <em>went</em>.\n  "Go," she said.</p><p>Soft­hyphen here.</p></body></html>`,
      'application/xhtml+xml'
    )
    const ranges = locateSentences(doc, [
      { id: 'h', text: 'Chapter One' },
      { id: 'a', text: '"Go," she said.' },
      { id: 'b', text: 'He went.' },
      { id: 'missing', text: 'Not in this chapter.' },
      { id: 'c', text: '"Go," she said.' },
      { id: 'd', text: 'Softhyphen here.' }
    ])
    expect(ranges.get('h')!.toString()).toBe('Chapter  One')
    expect(ranges.get('a')!.toString()).toBe('"Go," she said.')
    expect(ranges.get('b')!.toString()).toBe('He went.')
    expect(ranges.has('missing')).toBe(false)
    // The repeat is found after the first one, in the second line.
    const c = ranges.get('c')!
    expect(c.toString()).toBe('"Go," she said.')
    expect(c.startOffset).toBeGreaterThan(ranges.get('a')!.startOffset)
    expect(ranges.get('d')!.toString()).toBe('Soft­hyphen here.')
  })
})
