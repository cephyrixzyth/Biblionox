import { chunk } from '../src/reader/look'
import { pageFromLocator, readerFormat } from '../src/reader/protocol'

describe('reader', () => {
  it('picks a reader by format or MIME type', () => {
    expect(readerFormat('epub', 'application/octet-stream')).toBe('epub')
    expect(readerFormat('', 'application/pdf')).toBe('pdf')
    expect(readerFormat('cbz', '')).toBe('comic')
    expect(readerFormat('azw3', '')).toBe('mobi')
    expect(readerFormat('cbr', 'application/x-cbr')).toBe('comic')
    expect(readerFormat('CB7', '')).toBe('comic')
    // Documents come as an EPUB the server makes.
    for (const f of ['txt', 'md', 'html', 'docx', 'odt', 'rtf']) expect(readerFormat(f, '')).toBe('epub')
    expect(readerFormat('mp3', 'audio/mpeg')).toBeNull()
  })

  it('reads page locators like the web app', () => {
    expect(pageFromLocator('page:12')).toBe(12)
    expect(pageFromLocator('epubcfi(/6/2)')).toBeNull()
    expect(pageFromLocator(null)).toBeNull()
  })

  it('splits base64 on 4-character boundaries so each piece decodes', () => {
    const text = Buffer.from('x'.repeat(1000)).toString('base64')
    const pieces = chunk(text, 103)
    expect(pieces.every((p) => p.length % 4 === 0 || p === pieces[pieces.length - 1])).toBe(true)
    expect(Buffer.concat(pieces.map((p) => Buffer.from(p, 'base64'))).toString()).toBe('x'.repeat(1000))
  })
})
