import { Buffer } from 'node:buffer'
// Builds small but real sample books for the browser tests: an EPUB, a PDF, a CBZ, a CBR and a two-track audiobook.
import { strToU8, zipSync } from 'fflate'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deflateSync } from 'node:zlib'

const xhtml = (title, body) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`

export function epub() {
  const para = (n) => Array.from({ length: n }, (_, i) => `<p>Paragraph ${i + 1} of the quiet lantern story, written to fill several pages of text.</p>`).join('')
  return zipSync(
    {
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
      ),
      'OEBPS/content.opf': strToU8(
        `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:3c1d2b7e-0000-4000-8000-000000000001</dc:identifier><dc:title>The Lantern</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`
      ),
      'OEBPS/nav.xhtml': strToU8(
        xhtml('Contents', '<nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter One</a></li><li><a href="c2.xhtml">Chapter Two</a></li></ol></nav>')
      ),
      'OEBPS/c1.xhtml': strToU8(xhtml('Chapter One', `<h1>Chapter One</h1>${para(40)}`)),
      'OEBPS/c2.xhtml': strToU8(
        xhtml('Chapter Two', `<h1>Chapter Two</h1><p>The harbor bell rang twice.<a epub:type="noteref" href="#n1">1</a></p>${para(40)}<aside epub:type="footnote" id="n1"><p>The bell is older than the town.</p></aside>`)
      )
    },
    { level: 6 }
  )
}

/** A two-page PDF with real text, built by hand with a correct cross-reference table. */
export function pdf() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>'
  ]
  const stream = (s) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`
  objs.push(stream('BT /F1 18 Tf 40 340 Td (Harbor page one) Tj ET'))
  objs.push(stream('BT /F1 18 Tf 40 340 Td (Lighthouse page two) Tj ET'))
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** A three-page PDF with enough text on each page for a recap to have something behind the reader. */
export function ledgerPdf() {
  const pages = [1, 2, 3].map((n) => Array.from({ length: 28 }, (_, i) => `Tally ${i + 1} on sheet ${n} of the slip ledger, kept in pencil.`))
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>']
  pages.forEach((_, i) => objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents ${6 + i} 0 R /Resources << /Font << /F1 9 0 R >> >> >>`))
  for (const lines of pages) {
    const s = `BT /F1 8 Tf 12 TL 20 380 Td ${lines.map((l) => `(${l}) Tj T*`).join(' ')} ET`
    objs.push(`<< /Length ${s.length} >>\nstream\n${s}\nendstream`)
  }
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** A Chinese EPUB in simplified characters. It isn't in the library: tests give it to the reader themselves. */
export function chineseEpub() {
  const chapter = (title) => strToU8(xhtml(title, `<h1>${title}</h1><p>皇后在后面说，里面的头发很干净。</p>${'<p>他发现港口的钟响了两次。</p>'.repeat(30)}`))
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    ),
    'OEBPS/content.opf': strToU8(
      `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:3c1d2b7e-0000-4000-8000-0000000000c1</dc:identifier><dc:title>港口</dc:title><dc:language>zh</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`
    ),
    'OEBPS/nav.xhtml': strToU8(xhtml('目录', '<nav epub:type="toc"><ol><li><a href="c1.xhtml">第一章 港口</a></li><li><a href="c2.xhtml">第二章 头发</a></li></ol></nav>')),
    'OEBPS/c1.xhtml': chapter('第一章 港口'),
    'OEBPS/c2.xhtml': chapter('第二章 头发')
  })
}

/** A Japanese EPUB whose lines run down the page, with readings above some words. */
export function verticalEpub() {
  const para = (i) => `<p id="p${i}">${i}。<ruby>海<rt>うみ</rt></ruby>の<ruby>朝<rt>あさ</rt></ruby>は静かで、船が港を出ていく。灯台の光がまだ残っている。</p>`
  const page = (title, body) => xhtml(title, body).replace('</head>', '<style>html { writing-mode: vertical-rl; -webkit-writing-mode: vertical-rl; }</style></head>')
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    ),
    'OEBPS/content.opf': strToU8(
      `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:3c1d2b7e-0000-4000-8000-000000000009</dc:identifier><dc:title>海の朝</dc:title><dc:language>ja</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine page-progression-direction="rtl"><itemref idref="c1"/></spine></package>`
    ),
    'OEBPS/nav.xhtml': strToU8(xhtml('目次', '<nav epub:type="toc"><ol><li><a href="c1.xhtml">一</a></li></ol></nav>')),
    'OEBPS/c1.xhtml': strToU8(page('一', `<h1>一</h1>${Array.from({ length: 80 }, (_, i) => para(i + 1)).join('')}`))
  })
}

/** A picture book of four fixed pages, 600 by 800, that reads itself aloud: two seconds of sound a page. */
export function pictureEpub() {
  const lines = ['One gull sat on the roof.', 'Two gulls sat on the boat.', 'Three gulls sat on the wall.', 'Then they all flew home.']
  const page = (i) => xhtml(`Page ${i + 1}`, `<p id="w1" style="position:absolute;left:60px;top:600px;margin:0;font-size:40px">${lines[i]}</p>`)
    .replace('</head>', '<meta name="viewport" content="width=600, height=800"/></head>')
    .replace('<body>', `<body style="margin:0;background:hsl(${i * 80} 60% 85%)">`)
  const smil = (i) => `<?xml version="1.0" encoding="utf-8"?><smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><par id="a"><text src="p${i + 1}.xhtml#w1"/><audio src="voice.wav" clipBegin="${i * 2}s" clipEnd="${i * 2 + 2}s"/></par></body></smil>`
  const each = (f) => lines.map((_, i) => f(i)).join('')
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    ),
    'OEBPS/content.opf': strToU8(
      `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id" prefix="rendition: http://www.idpf.org/vocab/rendition/#"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:3c1d2b7e-0000-4000-8000-000000000010</dc:identifier><dc:title>Four Gulls</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta><meta property="rendition:layout">pre-paginated</meta><meta property="media:duration">8s</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="v" href="voice.wav" media-type="audio/wav"/>${each((i) => `<item id="p${i + 1}" href="p${i + 1}.xhtml" media-type="application/xhtml+xml" media-overlay="s${i + 1}"/><item id="s${i + 1}" href="s${i + 1}.smil" media-type="application/smil+xml"/>`)}</manifest><spine>${each((i) => `<itemref idref="p${i + 1}"/>`)}</spine></package>`
    ),
    'OEBPS/nav.xhtml': strToU8(xhtml('Contents', `<nav epub:type="toc"><ol>${each((i) => `<li><a href="p${i + 1}.xhtml">Page ${i + 1}</a></li>`)}</ol></nav>`)),
    'OEBPS/voice.wav': wav(8),
    ...Object.fromEntries(lines.flatMap((_, i) => [[`OEBPS/p${i + 1}.xhtml`, strToU8(page(i))], [`OEBPS/s${i + 1}.smil`, strToU8(smil(i))]]))
  })
}

/** A two-chapter EPUB of its own, for the audiobook that has an ebook but no read-along. */
export function driftEpub() {
  const para = (c) => Array.from({ length: 60 }, (_, i) => `<p>Marlow mended row ${i + 1} of the drift nets in part ${c}.</p>`).join('')
  return zipSync(
    {
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
      ),
      'OEBPS/content.opf': strToU8(
        `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:3c1d2b7e-0000-4000-8000-000000000003</dc:identifier><dc:title>The Drift Net</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/><item id="chart" href="chart.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`
      ),
      'OEBPS/nav.xhtml': strToU8(xhtml('Contents', '<nav epub:type="toc"><ol><li><a href="c1.xhtml">Part One</a></li><li><a href="c2.xhtml">Part Two</a></li></ol></nav><nav epub:type="page-list"><ol><li><a href="c1.xhtml">1</a></li><li><a href="c2.xhtml">9</a></li></ol></nav>')),
      'OEBPS/c1.xhtml': strToU8(xhtml('Part One', `<h1>Part One</h1>${para(1)}`)),
      'OEBPS/c2.xhtml': strToU8(xhtml('Part Two', `<h1>Part Two</h1>${para(2)}<p><img src="chart.png" alt="A chart of the bay"/></p>`)),
      'OEBPS/chart.png': png(240, 160, [40, 120, 160])
    },
    { level: 6 }
  )
}

function crc32(buf) {
  let c
  const table = []
  for (let n = 0; n < 256; n++) {
    c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  let crc = 0xffffffff
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** A solid-colour PNG with a white border, so border trimming has something to trim. */
export /** One plain picture in a white border, or several where `panels` ([x, y, width, height]) says. */
function png(width, height, rgb, panels) {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0
    for (let x = 0; x < width; x++) {
      const border = panels ? !panels.some(([l, t, w, h]) => x >= l && x < l + w && y >= t && y < t + h) : x < width * 0.1 || x >= width * 0.9 || y < height * 0.1 || y >= height * 0.9
      const i = y * (width * 3 + 1) + 1 + x * 3
      raw[i] = border ? 255 : rgb[0]
      raw[i + 1] = border ? 255 : rgb[1]
      raw[i + 2] = border ? 255 : rgb[2]
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

export function cbz() {
  return zipSync({
    'p1.png': png(60, 90, [200, 40, 40]),
    'p2.png': png(60, 90, [40, 200, 40]),
    'p3.png': png(60, 90, [40, 40, 200]),
    'p10.png': png(120, 90, [200, 200, 40]),
    'p4.png': png(60, 90, [40, 200, 200])
  })
}

/** A comic of two pages: four panels in a grid, then one picture alone. */
export function panelComic() {
  const grid = [
    [10, 10, 130, 180],
    [160, 10, 130, 180],
    [10, 210, 130, 180],
    [160, 210, 130, 180]
  ]
  return zipSync({ 'g1.png': png(300, 400, [40, 90, 160], grid), 'g2.png': png(300, 400, [160, 90, 40]) })
}

/**
 * An uncompressed RAR 5 archive of four pages, written by hand since no library writes RAR.
 * The server repacks it as a CBZ for the reader.
 */
export function cbr() {
  const vint = (n) => {
    const out = []
    do {
      let b = n & 0x7f
      n = Math.floor(n / 128)
      if (n > 0) b |= 0x80
      out.push(b)
    } while (n > 0)
    return Buffer.from(out)
  }
  const u32 = (n) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(n >>> 0)
    return b
  }
  const block = (body) => {
    const sized = Buffer.concat([vint(body.length), body])
    return Buffer.concat([u32(crc32(sized)), sized])
  }
  const pages = { 'Waves/w1.png': png(60, 90, [20, 60, 160]), 'Waves/w2.png': png(60, 90, [20, 120, 160]), 'Waves/w3.png': png(60, 90, [20, 160, 120]), 'Waves/w10.png': png(60, 90, [160, 60, 20]) }
  const parts = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]), block(Buffer.concat([vint(1), vint(0), vint(0)]))]
  for (const [name, data] of Object.entries(pages)) {
    const n = Buffer.from(name)
    // File header with a data area; store method, Unix host, CRC32 of the data.
    parts.push(block(Buffer.concat([vint(2), vint(2), vint(data.length), vint(4), vint(data.length), vint(0o100644), u32(crc32(data)), vint(0), vint(1), vint(n.length), n])), data)
  }
  parts.push(block(Buffer.concat([vint(5), vint(0), vint(0)])))
  return Buffer.concat(parts)
}

/** Silent mono WAV of the given length. */
export function wav(seconds, rate = 8000) {
  const n = seconds * rate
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

/**
 * Text of the read-along sample: two chapters, each narrated in its own track, 30 seconds per
 * sentence, so audio that really plays during a test doesn't move on to the next sentence.
 */
export const KEEPER = [
  ['Chapter One', 'The lighthouse keeper woke before the sun.', 'She climbed the narrow stairs and checked the great lamp.', 'Outside, the sea was calm and grey.', 'A single gull circled the tower twice and flew away toward the harbor.'],
  ['Chapter Two', 'By noon the wind had changed.', 'Fishing boats hurried home across the bay.', 'The keeper wrote the weather in her logbook and lit the stove.', 'When the storm arrived, the lamp was already burning bright.']
]

export function keeperEpub() {
  return zipSync(
    {
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
      ),
      'OEBPS/content.opf': strToU8(
        `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:5b0c7f1e-0000-4000-8000-000000000005</dc:identifier><dc:title>The Keeper</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`
      ),
      'OEBPS/nav.xhtml': strToU8(xhtml('Contents', '<nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter One</a></li><li><a href="c2.xhtml">Chapter Two</a></li></ol></nav>')),
      ...Object.fromEntries(KEEPER.map(([title, ...rest], i) => [`OEBPS/c${i + 1}.xhtml`, strToU8(xhtml(title, `<h1>${title}</h1><p>${rest.join(' ')}</p>`))]))
    },
    { level: 6 }
  )
}

/** The sync map the alignment service would return for the sample. */
export function keeperAlignment() {
  const sentences = KEEPER.flatMap((list, c) =>
    list.map((text, i) => ({ id: `c${c + 1}-s${i}`, href: `OEBPS/c${c + 1}.xhtml`, text, track: c, start: i * 30, end: i * 30 + 30, kind: 'matched' }))
  )
  return {
    map: {
      version: 1,
      language: 'en',
      granularity: 'sentence',
      model: 'quartznet15x5',
      tracks: [
        { name: '0001.wav', duration: 150 },
        { name: '0002.wav', duration: 150 }
      ],
      chapters: KEEPER.map((l, c) => ({ href: `OEBPS/c${c + 1}.xhtml`, title: l[0], status: 'aligned', sentences: 5, matched: 5, score: 95 })),
      sentences,
      stats: { sentences: 10, matched: 10, interpolated: 0, unread: 0, audioSeconds: 300, alignedSeconds: 300 }
    },
    markup: {}
  }
}

export function writeFixtures(dir) {
  const files = {
    epub: path.join(dir, 'lantern.epub'),
    pdf: path.join(dir, 'harbor.pdf'),
    cbz: path.join(dir, 'tides.cbz'),
    cbr: path.join(dir, 'waves.cbr'),
    panels: path.join(dir, 'gulls.cbz'),
    track1: path.join(dir, 'chorus-01.wav'),
    track2: path.join(dir, 'chorus-02.wav'),
    keeper: path.join(dir, 'keeper.epub'),
    keeper1: path.join(dir, 'keeper-01.wav'),
    keeper2: path.join(dir, 'keeper-02.wav'),
    ledger: path.join(dir, 'ledger.pdf'),
    drift: path.join(dir, 'drift.epub'),
    picture: path.join(dir, 'gulls.epub'),
    vertical: path.join(dir, 'umi.epub'),
    driftAudio: path.join(dir, 'drift.wav'),
    echo1: path.join(dir, 'echo-one.wav'),
    echo2: path.join(dir, 'echo-two.wav'),
    mooring: path.join(dir, 'mooring.md')
  }
  writeFileSync(files.epub, epub())
  writeFileSync(files.pdf, pdf())
  writeFileSync(files.cbz, cbz())
  writeFileSync(files.cbr, cbr())
  writeFileSync(files.panels, panelComic())
  writeFileSync(files.track1, wav(6))
  writeFileSync(files.track2, wav(6))
  writeFileSync(files.ledger, ledgerPdf())
  writeFileSync(files.drift, driftEpub())
  writeFileSync(files.picture, pictureEpub())
  writeFileSync(files.vertical, verticalEpub())
  writeFileSync(files.driftAudio, wav(60))
  writeFileSync(files.keeper, keeperEpub())
  writeFileSync(files.keeper1, wav(150))
  writeFileSync(files.keeper2, wav(150))
  writeFileSync(files.echo1, wav(4))
  writeFileSync(files.echo2, wav(4))
  writeFileSync(files.mooring, '# Ropes\n\nA **bowline** holds under load.\n\n- hemp\n- nylon\n\n> Coil it dry.\n\n# Anchors\n\nThe fluke digs into the mud.\n')
  return files
}

/** A tiny StarDict dictionary (plain .dict) for the reader's word lookup. */
export function writeStarDict(dir) {
  mkdirSync(dir, { recursive: true })
  const entries = [
    ['harbor', 'A sheltered place where ships stay.'],
    ['lantern', 'A case with a light inside, carried by hand.'],
    ['quiet', 'Making little or no noise.']
  ]
  const idx = []
  const data = []
  let offset = 0
  for (const [word, def] of entries) {
    const d = Buffer.from(def, 'utf8')
    const pos = Buffer.alloc(8)
    pos.writeUInt32BE(offset, 0)
    pos.writeUInt32BE(d.length, 4)
    idx.push(Buffer.from(word + '\0', 'utf8'), pos)
    data.push(d)
    offset += d.length
  }
  writeFileSync(path.join(dir, 'sample-en.ifo'), `StarDict's dict ifo file\nversion=2.4.2\nbookname=Sample dictionary\nwordcount=${entries.length}\nsametypesequence=m\n`)
  writeFileSync(path.join(dir, 'sample-en.idx'), Buffer.concat(idx))
  writeFileSync(path.join(dir, 'sample-en.dict'), Buffer.concat(data))
}
