import { afterAll, describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { offload, stopOffload } from '../src/jobs/offload.js'
import { normalise } from '../src/search/text.js'
import { tempDir } from './helpers.js'

afterAll(() => stopOffload())

describe('helper thread for heavy file work', () => {
  it('runs a named function and gives back what it returns', async () => {
    expect(await offload<string>('search/text', 'normalise', ['Ünïcode  Text'])).toBe(normalise('Ünïcode  Text'))
  })

  it('hands back byte arrays, and keeps the server answering while it works', async () => {
    const dir = tempDir('offload')
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'comic.cbz')
    writeFileSync(file, zipSync({ '002.png': strToU8('second'), '001.png': strToU8('first') }))
    let ticks = 0
    const timer = setInterval(() => ticks++, 1)
    const page = await offload<{ data: Uint8Array; ext: string } | null>('library/covers', 'cbzFirstPageOf', [file])
    clearInterval(timer)
    expect(Buffer.from(page!.data).toString()).toBe('first')
    expect(page!.ext).toBe('png')
    expect(ticks).toBeGreaterThan(0)
  })

  it('passes on a failure, and carries on afterwards', async () => {
    await expect(offload('search/text', 'epubSectionsOf', ['/nowhere/missing.epub'])).rejects.toThrow(/ENOENT|no such file/i)
    expect(await offload<string>('search/text', 'normalise', ['ok'])).toBe('ok')
  })
})
