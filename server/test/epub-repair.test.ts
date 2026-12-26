import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { repairEpub } from '../src/sync/epub-repair.js'
import { makeEpub } from './helpers/epub.js'

const PAGE = 'OEBPS/text/c0.xhtml'
const OPF = 'OEBPS/content.opf'

/** A sound book with some of its files replaced. */
function book(change: Record<string, string | Uint8Array | ((old: string) => string)> = {}) {
  const files = unzipSync(makeEpub('Quiet Harbor'))
  const nav = 'OEBPS/nav.xhtml'
  files[nav] = strToU8(strFromU8(files[nav]).replace('<?xml version="1.0"?>', '<?xml version="1.0" encoding="utf-8"?>'))
  for (const [name, to] of Object.entries(change)) files[name] = typeof to === 'function' ? strToU8(to(strFromU8(files[name]))) : typeof to === 'string' ? strToU8(to) : to
  return zipSync(files)
}
const mend = (change: Parameters<typeof book>[0], language?: string) => {
  const r = repairEpub(book(change), language)
  return { repairs: r?.repairs, file: (name: string) => strFromU8(unzipSync(r!.out)[name]), raw: r?.out }
}

describe('mending an EPUB for a Kindle', () => {
  it('leaves a sound book alone', () => {
    expect(repairEpub(book())).toBeNull()
  })

  it('says how the letters are encoded, and re-saves pages that used something else', () => {
    const quiet = mend({ [PAGE]: (p) => p.replace(' encoding="utf-8"', '').replace('quiet', 'quiét') })
    expect(quiet.repairs).toEqual(['encoding'])
    expect(quiet.file(PAGE)).toMatch(/^<\?xml version="1.0" encoding="utf-8"\?>\s*<html/)
    expect(quiet.file(PAGE)).toContain('quiét')

    const old = Buffer.from('<?xml version="1.0" encoding="iso-8859-1"?><html><head><meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"/></head><body><p>Café</p></body></html>', 'latin1')
    const saved = mend({ [PAGE]: new Uint8Array(old) })
    expect(saved.file(PAGE)).toContain('Café')
    expect(saved.file(PAGE)).not.toContain('8859')

    // Says nothing and isn't UTF-8 either.
    expect(mend({ [PAGE]: new Uint8Array(Buffer.from('<html><body><p>Café</p></body></html>', 'latin1')) }).file(PAGE)).toContain('Café')
    const wide = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<?xml version="1.0" encoding="utf-16"?><html><body><p>Café</p></body></html>', 'utf16le')])
    expect(mend({ [PAGE]: new Uint8Array(wide) }).file(PAGE)).toMatch(/^<\?xml version="1.0" encoding="utf-8"\?>\s*<html><body><p>Café/)
  })

  it("points contents entries at the page when they name its body, and leaves the rest", () => {
    const r = mend({
      [PAGE]: (p) => p.replace('<body>', '<body class="x" id="start">').replace('<h1>', '<h1 id="top">'),
      'OEBPS/nav.xhtml': (p) => p.replace('<li>One</li>', '<li><a href="text/c0.xhtml#start">One</a></li><li><a href="text/c0.xhtml#top">Top</a></li>'),
      'OEBPS/toc.ncx': '<ncx><navMap><navPoint><content src="text/c0.xhtml#start"/></navPoint></navMap></ncx>'
    })
    expect(r.repairs).toEqual(['contents'])
    expect(r.file('OEBPS/nav.xhtml')).toContain('href="text/c0.xhtml">One')
    expect(r.file('OEBPS/nav.xhtml')).toContain('href="text/c0.xhtml#top"')
    expect(r.file('OEBPS/toc.ncx')).toContain('src="text/c0.xhtml"')
  })

  it('gives the book a language when it has none, or one that is not a code', () => {
    const set = (to: string) => (p: string) => p.replace('<dc:language>en</dc:language>', to)
    expect(mend({ [OPF]: set('') }, 'fr').file(OPF)).toMatch(/<dc:language[^>]*>fr<\/dc:language><\/metadata>/)
    expect(mend({ [OPF]: set('<dc:language/>') }, 'fr').file(OPF)).toContain('<dc:language>fr</dc:language>')
    expect(mend({ [OPF]: set('<dc:language>und</dc:language>') }).file(OPF)).toContain('<dc:language>en</dc:language>')
    expect(mend({ [OPF]: set('<dc:language>English</dc:language>') }, 'fr').file(OPF)).toContain('<dc:language>en</dc:language>')
    expect(mend({ [OPF]: set('<dc:language>en_GB</dc:language>') }).file(OPF)).toContain('<dc:language>en-GB</dc:language>')
    expect(repairEpub(book({ [OPF]: set('<dc:language>pt-BR</dc:language>') }))).toBeNull()
  })

  it('drops pictures with no source and keeps the others', () => {
    const r = mend({ [PAGE]: (p) => p.replace('<p>', '<p><img alt="a > b"/><img src=""/><img src="../images/cover.png" alt="kept"/>') })
    expect(r.repairs).toEqual(['pictures'])
    expect(r.file(PAGE).match(/<img/g)).toHaveLength(1)
    expect(r.file(PAGE)).toContain('kept')
  })

  it('packs the mimetype first and unpacked', () => {
    const r = mend({ [PAGE]: (p) => p.replace(' encoding="utf-8"', '') })
    expect(Buffer.from(r.raw!.subarray(30, 58)).toString()).toBe('mimetypeapplication/epub+zip')
  })

  it('leaves a locked book as it is, but not one whose fonts are scrambled', () => {
    const lock = (algorithm: string) => ({ [PAGE]: (p: string) => p.replace(' encoding="utf-8"', ''), 'META-INF/encryption.xml': `<encryption><enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/></enc:EncryptedData></encryption>` })
    expect(repairEpub(book(lock('http://www.w3.org/2001/04/xmlenc#aes128-cbc')))).toBeNull()
    expect(repairEpub(book(lock('http://www.idpf.org/2008/embedding')))?.repairs).toEqual(['encoding'])
  })
})
