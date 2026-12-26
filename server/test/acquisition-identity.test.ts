import { describe, expect, it } from 'vitest'
import { decide, DEFAULT_RULES, type WantedBook } from '../src/acquisition/release.js'

const why = (title: string, book: WantedBook, kind: 'ebook' | 'audiobook' | 'comic' = 'ebook') =>
  decide({ guid: title, title, protocol: 'torrent', seeders: 5 }, book, kind, DEFAULT_RULES[kind], new Set()).rejections

const plain: WantedBook = { title: 'Salt and Starlight', authors: ['Mira Vale'] }
const second: WantedBook = { title: 'Glass Tide', authors: ['Mira Vale'], series: 'Harbor Tales', position: '2', siblings: ['The Lamp Keeper', 'Night Ferry'] }

describe('one book wanted', () => {
  it('passes over box sets, omnibuses and runs of books', () => {
    for (const name of [
      'Mira Vale - Salt and Starlight Omnibus [EPUB]',
      'Mira Vale - Salt and Starlight Box Set [EPUB]',
      'Mira Vale - Salt and Starlight - The Complete Series [EPUB]',
      'Mira.Vale.Salt.and.Starlight.Books.1-3.EPUB',
      'Mira Vale - Salt and Starlight Collection [EPUB]',
      'Mira Vale - Salt and Starlight 3 Book Set [EPUB]'
    ])
      expect(why(name, plain), name).toContain('A box set or omnibus, not one book')
  })

  it('keeps a book whose own title says collection or omnibus', () => {
    expect(why('Mira Vale - The Salt Omnibus [EPUB]', { title: 'The Salt Omnibus', authors: ['Mira Vale'] })).toEqual([])
    expect(why('Mira Vale - A Collection of Salt [EPUB]', { title: 'A Collection of Salt', authors: ['Mira Vale'] })).toEqual([])
  })

  it('passes over summaries, study guides and samplers', () => {
    for (const name of [
      'Summary of Salt and Starlight by Mira Vale [EPUB]',
      'Salt and Starlight - Study Guide - Mira Vale [EPUB]',
      'Mira Vale - Salt and Starlight Sampler [EPUB]',
      'Mira Vale - Salt and Starlight (Excerpt) [EPUB]',
      'Mira Vale - Salt and Starlight SAMPLE [EPUB]',
      'Workbook for Mira Vale Salt and Starlight [EPUB]'
    ])
      expect(why(name, plain), name).toContain('A summary, study guide or sample')
  })
})

describe('which book of a series', () => {
  it('refuses another number and accepts its own', () => {
    expect(why('Mira Vale - Harbor Tales 03 - Glass Tide [EPUB]', second)).toContain('Number 3 in the series, not 2')
    expect(why('Mira Vale - Glass Tide (Harbor Tales, Book 1) [EPUB]', second)).toContain('Number 1 in the series, not 2')
    expect(why('Mira Vale - Harbor Tales 02 - Glass Tide [EPUB]', second)).toEqual([])
    expect(why('Mira Vale - Glass Tide (Harbor Tales #2) (2024) [EPUB]', second)).toEqual([])
    expect(why('Mira Vale - Glass Tide [EPUB]', second)).toEqual([])
  })

  it('refuses a sibling title that fits better', () => {
    const dune: WantedBook = { title: 'Salt', authors: ['Mira Vale'], siblings: ['Salt Harvest'] }
    expect(why('Mira Vale - Salt Harvest [EPUB]', dune)).toContain('Looks like another book: Salt Harvest')
    expect(why('Mira Vale - Salt [EPUB]', dune)).toEqual([])
    const longer: WantedBook = { title: 'Salt Harvest', authors: ['Mira Vale'], siblings: ['Salt'] }
    expect(why('Mira Vale - Salt Harvest [EPUB]', longer)).toEqual([])
  })

  it('refuses a match on the series name alone', () => {
    const first: WantedBook = { title: 'Harbor Tales: The Lamp Keeper', authors: ['Mira Vale'], series: 'Harbor Tales', position: '1' }
    expect(why('Mira Vale - Harbor Tales - Night Ferry [EPUB]', first)).toContain('Only the series name matches, not the title')
    expect(why('Mira Vale - Harbor Tales - The Lamp Keeper [EPUB]', first)).toEqual([])
    expect(why('Mira Vale - Harbor Tales 01 [EPUB]', first)).toEqual([])
    const named: WantedBook = { title: 'Harbor Tales', authors: ['Mira Vale'], series: 'Harbor Tales', position: '1', siblings: ['Night Ferry'] }
    expect(why('Mira Vale - Harbor Tales - Night Ferry [EPUB]', named)).toContain('Looks like another book: Night Ferry')
    expect(why('Mira Vale - Harbor Tales [EPUB]', named)).toEqual([])
  })
})

describe('the right author', () => {
  it('refuses a namesake', () => {
    expect(why('John Vale - Salt and Starlight [EPUB]', plain)).toContain('By another author: John Vale')
    expect(why('Salt and Starlight by Mira Stone [EPUB]', plain)).toContain('By another author: Mira Stone')
    expect(why('Vale, Tobias - Salt and Starlight [EPUB]', plain)).toContain('By another author: Tobias Vale')
  })

  it('accepts initials, "Last, First", co-authors and names without an author', () => {
    for (const name of [
      'Mira Vale - Salt and Starlight [EPUB]',
      'M. Vale - Salt and Starlight [EPUB]',
      'Vale, Mira - Salt and Starlight [EPUB]',
      'Mira Vale & John Stone - Salt and Starlight [EPUB]',
      'Salt and Starlight [EPUB]',
      'Vale Chronicles - Salt and Starlight - Mira Vale [EPUB]'
    ])
      expect(why(name, plain), name).toEqual([])
    expect(why('JRR Tolkien - The Hobbit [EPUB]', { title: 'The Hobbit', authors: ['J. R. R. Tolkien'] })).toEqual([])
  })
})
