import { strToU8, zipSync } from 'fflate'

/** A short two-chapter book whose text is also spoken in the read-along tests. */
export const CHAPTERS = [
  {
    title: 'Chapter One',
    text: 'The lighthouse keeper woke before the sun. She climbed the narrow stairs and checked the great lamp. Outside, the sea was calm and grey. A single gull circled the tower twice and flew away toward the harbor.'
  },
  {
    title: 'Chapter Two',
    text: 'By noon the wind had changed. Fishing boats hurried home across the bay. The keeper wrote the weather in her logbook and lit the stove. When the storm arrived, the lamp was already burning bright.'
  }
]

const xhtml = (title: string, body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`

export function keeperEpub(): Uint8Array {
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    ),
    'OEBPS/content.opf': strToU8(
      `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:5b0c7f1e-0000-4000-8000-000000000005</dc:identifier><dc:title>The Keeper</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`
    ),
    'OEBPS/nav.xhtml': strToU8(xhtml('Contents', '<nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter One</a></li><li><a href="c2.xhtml">Chapter Two</a></li></ol></nav>'))
  }
  CHAPTERS.forEach((c, i) => (files[`OEBPS/c${i + 1}.xhtml`] = strToU8(xhtml(c.title, `<h1>${c.title}</h1><p>${c.text}</p>`))))
  return zipSync(files)
}

/** Silent mono WAV of the given length. */
export function wav(seconds: number, rate = 8000): Buffer {
  const n = Math.round(seconds * rate)
  const b = Buffer.alloc(44 + n)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + n, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate, 28)
  b.writeUInt16LE(1, 32)
  b.writeUInt16LE(8, 34)
  b.write('data', 36)
  b.writeUInt32LE(n, 40)
  b.fill(128, 44)
  return b
}
