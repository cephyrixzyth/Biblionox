import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { pickModel, overallProgress } from '../src/pipeline.js'
import { buildSyncMap, parseAudioRef, sentenceTexts } from '../src/syncmap.js'

describe('sync map', () => {
  it('reads audio references', () => {
    expect(parseAudioRef('OEBPS/Audio/0001%20a.mp3#t=1.5,3.25')).toEqual({ file: '0001 a.mp3', start: 1.5, end: 3.25 })
    expect(parseAudioRef('OEBPS/Audio/0001.mp3#t=,2')).toEqual({ file: '0001.mp3', start: 0, end: 2 })
    expect(parseAudioRef('OEBPS/Audio/0001.mp3')).toBeNull()
  })

  it('takes sentence text across inline markup and entities, and keeps nested sentences apart', () => {
    const xhtml =
      '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Skip me</title></head><body><p><span id="a">It was <em>very</em>\n   late &amp; dark.</span> <span id="b">Caf&#233; <span id="c">inner</span> after.</span></p></body></html>'
    const t = sentenceTexts(xhtml, new Set(['a', 'b', 'c']))
    expect(t.get('a')).toBe('It was very late & dark.')
    expect(t.get('b')).toBe('Café after.')
    expect(t.get('c')).toBe('inner')
  })

  it('walks nested groups, skips audio-only entries and counts sentences without audio as unread', () => {
    const doc = {
      guided: [
        {
          role: ['chapter'],
          children: [
            { role: ['x:text-range-large'], children: [{ textref: 'OPS/ch.xhtml#s1', audioref: 'Audio/0001.mp3#t=0,1.2', role: ['x:matched'] }] },
            { textref: 'OPS/ch.xhtml#h', audioref: 'Audio/0001.mp3#t=1.2,4', role: ['x:audio-only'] },
            { textref: 'OPS/ch.xhtml#s2', role: ['x:dropped'] },
            { textref: 'OPS/ch.xhtml#s3', audioref: 'Audio/0002.mp3#t=0.5,2', role: ['x:interpolated'] }
          ]
        }
      ]
    }
    const gnp = zipSync({ 'manifest.json': strToU8(JSON.stringify({ readingOrder: [{ href: 'GND/ch.json' }] })), 'GND/ch.json': strToU8(JSON.stringify(doc)) })
    const epub = zipSync({
      'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="OPS/package.opf"/></rootfiles></container>'),
      'OPS/ch.xhtml': strToU8('<html><body><p><span id="s1">One.</span> <span id="s2">Two.</span> <span id="s3">Three.</span></p></body></html>')
    })
    const { map } = buildSyncMap({
      gnp,
      markedEpub: epub,
      tracks: [
        { name: '0001.mp3', duration: 4 },
        { name: '0002.mp3', duration: 3 }
      ],
      language: 'en',
      model: 'mms',
      report: { spine: [{ href: 'ch.xhtml', title: 'Ch', status: 'aligned', score: 80 }, { href: 'back.xhtml', title: 'Back', status: 'skipped' }] }
    })
    expect(map.sentences.map((s) => [s.id, s.text, s.track, s.kind])).toEqual([
      ['s1', 'One.', 0, 'matched'],
      ['s3', 'Three.', 1, 'interpolated']
    ])
    expect(map.chapters).toEqual([
      { href: 'OPS/ch.xhtml', title: 'Ch', status: 'aligned', sentences: 2, matched: 1, score: 80 },
      { href: 'OPS/back.xhtml', title: 'Back', status: 'skipped', sentences: 0, matched: 0, score: null }
    ])
    expect(map.stats).toEqual({ sentences: 3, matched: 1, interpolated: 1, unread: 1, audioSeconds: 7, alignedSeconds: 2.7 })
  })

  it('picks the fast model where the language has one', () => {
    expect(pickModel('en-US')).toBe('quartznet15x5')
    expect(pickModel('nl')).toBe('mms')
    expect(pickModel('en', 'mms')).toBe('mms')
    expect(overallProgress('prepare', 0)).toBe(0)
    expect(overallProgress('emit', 0.5)).toBeCloseTo(0.42)
    expect(overallProgress('map', 1)).toBeCloseTo(1)
  })
})
