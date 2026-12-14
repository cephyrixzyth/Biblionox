import { describe, expect, it } from 'vitest'
import { downloadDisposition } from '../src/sync/opds.js'

describe('download file names', () => {
  it('keeps a plain name as it is', () => {
    expect(downloadDisposition('Dune.epub')).toBe(`attachment; filename="Dune.epub"; filename*=UTF-8''Dune.epub`)
  })

  it('carries the UTF-8 bytes in filename and the encoded name in filename*', () => {
    const header = downloadDisposition('Café Lantern.epub')
    // Node writes a header string as latin1, so these characters go out as the bytes C3 A9.
    expect(Buffer.from(header, 'latin1').toString('utf8')).toContain('filename="Café Lantern.epub"')
    expect(header).toContain("filename*=UTF-8''Caf%C3%A9%20Lantern.epub")
  })

  it('cannot be broken out of with quotes or new lines', () => {
    const header = downloadDisposition('a"b\\c\r\nX-Evil: 1.epub')
    expect(header).not.toMatch(/[\r\n]/)
    expect(header).toContain('filename="a_b_c__X-Evil: 1.epub"')
  })
})
