import type { GuideEntryInfo } from '@biblionox/api-client'
import { expect, it } from 'vitest'
import { MOST_DRAWN, ring, tiesIn } from '../src/readers/guideTies'

const who = (name: string, notes: string[], aliases: string[] = [], kind: GuideEntryInfo['kind'] = 'character'): GuideEntryInfo => ({ name, kind, aliases, notes: notes.map((note) => ({ chapter: null, note })), earlierNotes: 0 })

it('ties together those a note names, by any of their names', () => {
  const ties = tiesIn([
    who('Mira Vale', ['The keeper of the light, and sister of Tomas.', 'She argues with the Captain.']),
    who('Tomas Vale', ['He mends nets for his sister Mira.']),
    who('Captain Orrin', ['Runs the ferry to the harbour.'], ['the Captain']),
    who('Tom', ['A dog.']),
    who('The harbour', ['Where Mira lives.'], [], 'place')
  ])
  expect(ties.map((t) => [t.a, t.b, t.notes.length])).toEqual([
    ['Mira Vale', 'Tomas Vale', 2],
    ['Captain Orrin', 'Mira Vale', 1]
  ])
})
it('does not go by a family name two people share, or by part of a word', () => {
  expect(tiesIn([who('Mira Vale', ['Someone called Vale.']), who('Tomas Vale', ['Miraculous.'])])).toEqual([])
})
it('draws only so many, with neighbours side by side', () => {
  const pairs = Array.from({ length: 12 }, (_, i) => ({ a: `A${i}`, b: `B${i}`, notes: ['x'] }))
  const names = ring(pairs)
  expect(names).toHaveLength(MOST_DRAWN)
  const i = names.indexOf('A0')
  expect([names[i - 1], names[i + 1]]).toContain('B0')
})
