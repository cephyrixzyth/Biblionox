import type { FileInfo, WorkDetail } from '@biblionox/api-client'
import { describe, expect, it } from 'vitest'
import { copyFor, fileName, put, ReaderLost } from '../src/library/usbReader'

const file = (name: string, convertsTo: string[] = []) => ({ id: name, name, format: name.split('.').pop()!, convertsTo }) as unknown as FileInfo
const book = (...files: FileInfo[]) => ({ editions: [{ format: 'audiobook', holdings: [{ files: [file('a.mp3')] }] }, { format: 'ebook', holdings: [{ files }, {}] }] }) as unknown as WorkDetail

describe('the copy an e-reader gets', () => {
  it('is in the format that reads best on it, made if need be', () => {
    const epub = file('b.epub', ['kepub', 'mobi', 'txt'])
    expect(copyFor(book(epub), 'kobo')).toEqual({ path: '/files/b.epub/as/kepub', extension: 'kepub.epub' })
    expect(copyFor(book(epub, file('b.kepub.epub')), 'kobo')).toEqual({ path: '/files/b.kepub.epub?download=1', extension: 'kepub.epub' })
    expect(copyFor(book(epub), 'kindle')).toEqual({ path: '/files/b.epub/as/mobi', extension: 'mobi' })
    expect(copyFor(book(epub), 'other')).toEqual({ path: '/files/b.epub?download=1', extension: 'epub' })
    expect(copyFor(book(file('m.mobi', ['epub'])), 'other')?.path).toBe('/files/m.mobi/as/epub')
  })
  it('leaves a PDF as it is, and is none for a comic on a Kindle or a book with only sound', () => {
    expect(copyFor(book(file('p.pdf', ['kepub', 'epub'])), 'kobo')).toEqual({ path: '/files/p.pdf?download=1', extension: 'pdf' })
    expect(copyFor(book(file('c.cbz')), 'kindle')).toBeNull()
    expect(copyFor(book(), 'other')).toBeNull()
  })
  it('has a name every disk takes', () => {
    expect(fileName('What? A/B: "C"', 'Ada\u0000 Example', 'epub')).toBe('What A B C - Ada Example.epub')
    expect(fileName('...', undefined, 'pdf')).toBe('book.pdf')
    expect(fileName('../x', undefined, 'pdf')).not.toContain('/')
    expect(fileName('長'.repeat(200), undefined, 'epub')).toHaveLength(85)
  })
})

describe('writing it', () => {
  const disk = (write: () => Promise<void>) => {
    const log: string[] = []
    const dir = {
      getFileHandle: async (_: string, o?: { create?: boolean }) => {
        if (!o?.create) throw new Error('not there')
        return { createWritable: async () => ({ write, close: async () => void log.push('closed'), abort: async () => void log.push('aborted') }) }
      },
      removeEntry: async (name: string) => void log.push(`removed ${name}`)
    } as unknown as FileSystemDirectoryHandle
    return { dir, log }
  }
  it('leaves nothing behind when the e-reader is full or gone', async () => {
    const { dir, log } = disk(async () => Promise.reject(new Error('no room')))
    await expect(put(dir, 'a.epub', async () => new Response('book'))).rejects.toBeInstanceOf(ReaderLost)
    expect(log).toEqual(['aborted', 'removed a.epub'])
  })
  it('makes no file when the server refuses', async () => {
    const { dir, log } = disk(async () => undefined)
    await expect(put(dir, 'a.epub', async () => Promise.reject(new Error('Not found')))).rejects.not.toBeInstanceOf(ReaderLost)
    expect(log).toEqual([])
  })
})
