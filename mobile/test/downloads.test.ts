import type { BiblionoxClient, FileInfo } from '@biblionox/api-client'

// A file store in memory. Like the real one, a move finishes some time after it is asked for.
const mockDisk = new Map<string, string>()
jest.mock('expo-file-system', () => {
  class Entry {
    uri: string
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/')
    }
    get exists() {
      return mockDisk.has(this.uri)
    }
    get size() {
      return mockDisk.get(this.uri)?.length ?? null
    }
    create() {
      mockDisk.set(this.uri, '')
    }
    delete() {
      mockDisk.delete(this.uri)
    }
  }
  class File extends Entry {
    static async downloadFileAsync(_url: string, to: File) {
      mockDisk.set(to.uri, 'book')
      return to
    }
    async move(to: File) {
      await new Promise((r) => setTimeout(r, 5))
      mockDisk.set(to.uri, mockDisk.get(this.uri)!)
      mockDisk.delete(this.uri)
    }
  }
  return { File, Directory: Entry, Paths: { cache: { uri: 'cache' }, document: { uri: 'document' } } }
})

import { fileForReading } from '../src/downloads'

const client = { fileUrl: () => 'http://server/file', headersFor: () => ({}) } as unknown as BiblionoxClient
const pdf = { id: 'f1', name: 'Harbor Notes.pdf', size: 4 } as unknown as FileInfo

beforeEach(() => mockDisk.clear())

it('hands over a downloaded book only once its file is in place', async () => {
  const file = await fileForReading(client, pdf)
  expect(file.uri).toBe('cache/reading/f1.pdf')
  expect(file.exists).toBe(true)
  expect(mockDisk.has('cache/reading/f1.part')).toBe(false)
})
