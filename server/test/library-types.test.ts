import { describe, expect, it } from 'vitest'
import { classifyFile, LIBRARY_RULES } from '../src/library/library-types.js'
import { LIBRARY_TYPES } from '../src/model/index.js'

describe('library types', () => {
  it('has rules for every type', () => {
    expect(Object.keys(LIBRARY_RULES).sort()).toEqual([...LIBRARY_TYPES].sort())
  })
  it('classifies files per library type', () => {
    expect(classifyFile('books', '/b/Title/01.mp3')).toEqual({ kind: 'media', format: 'audiobook' })
    expect(classifyFile('books', '/b/Title/book.EPUB')).toEqual({ kind: 'media', format: 'ebook' })
    expect(classifyFile('audiobooks', '/b/Title/book.epub')).toEqual({ kind: 'ignored' })
    expect(classifyFile('comics', '/c/Series (2020)/Series 001.cbz')).toEqual({ kind: 'media', format: 'comic' })
    expect(classifyFile('manga', '/m/Series/ComicInfo.xml')).toEqual({ kind: 'sidecar' })
    expect(classifyFile('books', '/b/Title/metadata.opf')).toEqual({ kind: 'sidecar' })
    expect(classifyFile('books', '/b/Title/.DS_Store')).toEqual({ kind: 'ignored' })
    expect(classifyFile('physical', '/anything.epub')).toEqual({ kind: 'ignored' })
  })
})
