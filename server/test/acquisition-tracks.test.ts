import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { chapterNames, narratorOf, orderTracks, trackFileNames } from '../src/acquisition/tracks.js'

const root = path.join('dl', 'Salt')
const at = (...parts: string[]) => path.join(root, ...parts)
const tags = (list: [string, Record<string, string>][]) => new Map(list)

describe('track order', () => {
  it('follows disc and track tags when every file has its own place', () => {
    const files = [at('a.mp3'), at('b.mp3'), at('c.mp3')]
    const t = tags([
      [files[0], { track: '2/2', disc: '1/2' }],
      [files[1], { track: '1', disc: '2' }],
      [files[2], { track: '1/2', disc: '1/2' }]
    ])
    expect(orderTracks(root, files, t)).toEqual([files[2], files[0], files[1]])
  })

  it('goes by disc folder and number when tags are missing or repeat', () => {
    const files = [at('CD10', '1.mp3'), at('CD2', '10.mp3'), at('CD2', '2.mp3'), at('Disc Three', '1.mp3'), at('Disc One', '1.mp3')]
    const repeated = tags(files.map((f) => [f, { track: '1' }]))
    const expected = [files[4], files[2], files[1], files[3], files[0]]
    expect(orderTracks(root, files, repeated)).toEqual(expected)
    expect(orderTracks(root, files, new Map())).toEqual(expected)
  })

  it('leaves a part number in the book folder name alone', () => {
    const inPart = path.join('dl', 'Salt Part 2')
    const files = [path.join(inPart, '10.mp3'), path.join(inPart, '9.mp3')]
    expect(orderTracks(inPart, files, new Map())).toEqual([files[1], files[0]])
  })

  it('numbers file names that would repeat or sort the other way', () => {
    expect(trackFileNames([at('CD1', '01.mp3'), at('CD2', '01.mp3')])).toEqual(['1 - 01.mp3', '2 - 01.mp3'])
    expect(trackFileNames([at('b.mp3'), at('a.mp3')])).toEqual(['1 - b.mp3', '2 - a.mp3'])
    expect(trackFileNames([at('01 Opening.mp3'), at('02 Closing.mp3')])).toEqual(['01 Opening.mp3', '02 Closing.mp3'])
  })
})

describe('chapter names', () => {
  it('takes titles from tags, then file names, then a number', () => {
    const files = [at('01 - Opening.mp3'), at('02 - The Harbour.mp3'), at('03.mp3'), at('Salt and Starlight 04.mp3'), at('Track 5.mp3')]
    const t = tags([
      [files[0], { title: 'Prologue' }],
      [files[1], { title: 'Salt and Starlight' }],
      [files[2], { title: 'Salt and Starlight' }]
    ])
    expect(chapterNames(files, t, 'Salt and Starlight')).toEqual(['Prologue', 'The Harbour', 'Chapter 3', 'Chapter 4', 'Chapter 5'])
  })

  it('keeps numbered chapters that are named as such, and finds the narrator', () => {
    expect(chapterNames([at('Chapter 1.mp3'), at('Chapter 2.mp3')], new Map(), 'Salt')).toEqual(['Chapter 1', 'Chapter 2'])
    expect(narratorOf([{ composer: 'Ana Reyes' }])).toBe('Ana Reyes')
    expect(narratorOf([{ artist: 'Mira Vale' }])).toBeUndefined()
  })
})
