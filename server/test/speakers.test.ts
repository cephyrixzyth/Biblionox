import { describe, expect, it } from 'vitest'
import { PAUSE_MS, type Chapter } from '../src/reading/epub-text.js'
import { narratorOf, planOf } from '../src/reading/narrate.js'
import { cutLine, scriptOf } from '../src/reading/speakers.js'

const chapter = (...lines: string[]): Chapter => ({ title: 'One', text: lines.join('\n'), headings: [], skip: false })
/** Who says each spoken part, line by line. */
const who = (...lines: string[]) => scriptOf([chapter(...lines)]).chapters[0].map((l) => l.filter((p) => p.speaker !== undefined).map((p) => p.speaker))

describe('who says what', () => {
  it('cuts a line where someone speaks', () => {
    expect(cutLine('“Come in,” said Ann. “Mind the step.”').bits.map((b) => [b.said, b.text])).toEqual([[true, '“Come in,”'], [false, 'said Ann.'], [true, '“Mind the step.”']])
    expect(cutLine('‘Don’t,’ said Ann, ‘it’s wet.’').bits.map((b) => b.said)).toEqual([true, false, true])
    expect(cutLine('They called it the “iron mile” and laughed.').bits).toEqual([{ said: false, text: 'They called it the “iron mile” and laughed.' }])
    expect(cutLine("It wasn't 5' tall.").bits).toHaveLength(1)
    expect(cutLine('“It went on').open).toBe(true)
  })

  it('goes by the words around it', () => {
    expect(who('“Go,” said Ann.', 'Bo Reed whispered, “Why?”', '"Now," Mr. Hale quietly added.')).toEqual([['Ann'], ['Bo Reed'], ['Mr. Hale']])
    expect(who('—¿Qué hora es? —preguntó Ana—. Es tarde.', '—Las dos —dijo Luis.')).toEqual([['Ana', 'Ana'], ['Luis']])
    expect(who('« Bonjour », dit Marie.', '— Entrez, répondit Paul.')).toEqual([['Marie'], ['Paul']])
    expect(who('„Komm“, sagte Jonas.')).toEqual([['Jonas']])
  })

  it('lets two people take turns, until they stop', () => {
    expect(who('“Go,” said Ann.', '“No,” said Bo.', '“Please.”', '“No.”', 'He sat down.', '“Fine,” she said.', 'It rained.', 'It snowed.', 'It thawed.', '“Who is there?”')).toEqual([['Ann'], ['Bo'], ['Ann'], ['Bo'], [], ['Ann'], [], [], [], [null]])
  })

  it('keeps to one speaker over paragraphs, and sees what they do beside it', () => {
    expect(who('“Go,” said Ann.', '“No,” said Bo.', '“It was long ago', '“and far away.”', '“Oh.” Bo shut the door.')).toEqual([['Ann'], ['Bo'], ['Ann'], ['Ann'], ['Bo']])
  })

  it('knows a short name for a long one, and that pronouns are none', () => {
    const { people } = scriptOf([chapter('“One,” said Ann Vale.', '“Two,” said Ann.', '“Three,” He said.', '“Four,” said Bo.')])
    expect(people.map((p) => p.name).sort()).toEqual(['Ann Vale', 'Bo'])
  })
})

describe('an audiobook with a voice for each character', () => {
  const c = chapter('Ann looked up.', '“Come in,” said Ann. “Mind the step.”', '“Thanks,” said Bo.', '“Who is it?” called Cy.', 'Nobody answered.')
  const cast = { people: [{ name: 'Ann', voice: 'nova' }, { name: 'Bo', voice: 'onyx' }], others: 'echo' }

  it('is spoken in turns, with nothing lost', () => {
    const { pieces } = planOf([c], 'en', [], 1500, cast).chapters[0]
    expect(pieces.map((p) => [p.voice, p.text])).toEqual([
      [undefined, 'Ann looked up.'],
      ['nova', '“Come in,”'],
      [undefined, 'said Ann.'],
      ['nova', '“Mind the step.”'],
      ['onyx', '“Thanks,”'],
      [undefined, 'said Bo.'],
      ['echo', '“Who is it?”'],
      [undefined, 'called Cy.\nNobody answered.']
    ])
    expect(pieces.map((p) => p.pause)).toEqual([PAUSE_MS.paragraph, PAUSE_MS.turn, PAUSE_MS.turn, PAUSE_MS.paragraph, PAUSE_MS.turn, PAUSE_MS.paragraph, PAUSE_MS.turn, 0])
    expect(pieces.map((p) => p.text).join(' ').replace(/\s+/g, ' ')).toBe(c.text.replace(/\s+/g, ' '))
  })

  it('knows someone by less of their name', () => {
    const { pieces } = planOf([chapter('“Go,” said Ann.')], 'en', [], 1500, { people: [{ name: 'Ann Vale', voice: 'nova' }], others: null }).chapters[0]
    expect(pieces[0].voice).toBe('nova')
  })

  it('names its voices, and without a cast is as before', () => {
    expect(narratorOf('alloy', planOf([c], 'en', [], 1500, cast))).toBe('alloy, nova, onyx, echo (synthetic voices)')
    const plain = planOf([c], 'en')
    expect(plain.chapters[0].pieces.every((p) => p.voice === undefined)).toBe(true)
    expect(narratorOf('alloy', plain)).toBe('alloy (synthetic voice)')
  })
})
