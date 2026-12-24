import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from '@cantoo/pdf-lib'
import { createApp } from '../src/app.js'
import { addWork } from '../src/library/catalog.js'
import { addMarksToPdf, type PdfMark } from '../src/library/pdf-export.js'
import { Edition, File, Holding, User } from '../src/model/index.js'
import { freshDatabase, tempDir, userWithToken } from './helpers.js'

/** A PDF with one upright page, one shown turned a quarter, and one trimmed by a crop box. */
function book() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Rotate 90 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /CropBox [20 30 280 380] >>'
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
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

const at = '2026-12-01T10:00:00.000Z'
const MARKS: PdfMark[] = [
  { id: 'h1', kind: 'highlight', page: 1, color: '#4caf50', note: 'Why this matters — née', data: { size: [300, 400], rects: [[40, 50, 100, 12]] }, updatedAt: at },
  { id: 'n1', kind: 'note', page: 1, color: null, note: 'Pinned here', data: { at: [150, 200] }, updatedAt: at },
  {
    id: 'd1',
    kind: 'drawing',
    page: 1,
    color: null,
    note: null,
    data: {
      strokes: [
        { color: '#1f1f1f', width: 2, tool: 'pen', points: [10, 10, 20, 30, 40, 35] },
        { color: '#1f1f1f', width: 2, tool: 'pen', points: [60, 60, 70, 80, 90, 85], pressure: [0.2, 0.9, 0.4] },
        { color: '#f5c542', width: 14, tool: 'marker', points: [100, 300, 200, 300] },
        { color: '#1f1f1f', width: 2, tool: 'pen', points: [5, 5] }
      ]
    },
    updatedAt: at
  },
  // The page is 300 by 400 on paper and shown turned: 400 wide, 300 tall.
  { id: 'h2', kind: 'highlight', page: 2, color: null, note: null, data: { size: [400, 300], rects: [[10, 20, 100, 10]] }, updatedAt: at },
  // Shown through its crop box: 260 by 350, measured from the crop box's corner. Measured at twice the size.
  { id: 'h3', kind: 'highlight', page: 3, color: null, note: null, data: { size: [520, 700], rects: [[20, 40, 200, 20]] }, updatedAt: at },
  // A page the book doesn't have, and a mark with nowhere to sit, are left out.
  { id: 'x1', kind: 'highlight', page: 9, color: null, note: null, data: { rects: [[0, 0, 5, 5]] }, updatedAt: at },
  { id: 'x2', kind: 'highlight', page: 1, color: null, note: null, data: null, updatedAt: at }
]

async function annotsOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes)
  return doc.getPages().map((page) => {
    const list = page.node.Annots()
    return (list ? list.asArray() : []).map((ref) => doc.context.lookup(ref, PDFDict))
  })
}

const numbers = (d: PDFDict, key: string) => d.lookup(PDFName.of(key), PDFArray).asArray().map((v) => (v as PDFNumber).asNumber())
const subtype = (d: PDFDict) => d.lookup(PDFName.of('Subtype'), PDFName).decodeText()
const picture = (d: PDFDict) => {
  const stream = d.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N')) as PDFRawStream
  return { box: numbers(stream.dict, 'BBox'), ops: Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1') }
}

describe('a copy of a PDF with marks', () => {
  it('writes highlights, notes and drawings as annotations with their own pictures', async () => {
    const source = book()
    const before = Buffer.from(source)
    const { bytes, written } = await addMarksToPdf(source, MARKS, { author: 'reader' })
    expect(source.equals(before)).toBe(true)
    const [one, two, three] = await annotsOf(bytes)
    // A highlight, a note, and the drawing as one annotation per kind of line: pen and marker.
    expect(one.map(subtype)).toEqual(['Highlight', 'Text', 'Ink', 'Ink'])
    expect(written).toBe(6)

    const highlight = one[0]
    // 50 points down from the top of a 400-point page is 350 up from the bottom.
    expect(numbers(highlight, 'Rect')).toEqual([40, 338, 140, 350])
    expect(numbers(highlight, 'QuadPoints')).toEqual([40, 350, 140, 350, 40, 338, 140, 338])
    expect(numbers(highlight, 'C')).toEqual([0.298, 0.686, 0.314])
    expect(highlight.lookup(PDFName.of('Contents'))!.toString()).toMatch(/^<FEFF/)
    expect(picture(highlight).box).toEqual([40, 338, 140, 350])
    expect(picture(highlight).ops).toContain('40 50 100 12 re')

    expect(numbers(one[1], 'Rect')).toEqual([141, 191, 159, 209])
    const [pen, marker] = [one[2], one[3]]
    const lists = pen.lookup(PDFName.of('InkList'), PDFArray)
    expect(lists.size()).toBe(3)
    expect((lists.lookup(0, PDFArray).asArray() as PDFNumber[]).map((v) => v.asNumber())).toEqual([10, 390, 20, 370, 40, 365])
    // A plain line is stroked, a pressed one is a filled outline, a tap is a dot.
    expect(picture(pen).ops).toMatch(/ S\n/)
    expect((picture(pen).ops.match(/f\n/g) ?? []).length).toBe(2)
    expect(marker.lookup(PDFName.of('CA'), PDFNumber).asNumber()).toBe(0.4)
    expect(picture(marker).ops).toContain('/G gs')

    // Turned a quarter: across the screen is up the paper.
    expect(numbers(two[0], 'Rect')).toEqual([20, 10, 30, 110])
    expect(numbers(two[0], 'QuadPoints')).toEqual([20, 10, 20, 110, 30, 10, 30, 110])
    // Cropped and measured at twice the size: 10 across and 20 down from the crop box's top-left corner.
    expect(numbers(three[0], 'Rect')).toEqual([30, 350, 130, 360])
  })

  it('says so when the file is not a PDF it can read', async () => {
    await expect(addMarksToPdf(Buffer.from('not a pdf at all'), MARKS)).rejects.toThrow(/couldn't be read/)
  })
})

describe('GET /files/:id/with-notes', () => {
  let db: Sequelize
  let app: ReturnType<typeof createApp>
  let me: Awaited<ReturnType<typeof userWithToken>>
  let other: Awaited<ReturnType<typeof userWithToken>>
  let dir = ''
  let source = ''
  let fileId = ''
  let workId = ''
  let holdingId = ''

  beforeAll(async () => {
    dir = tempDir('marked')
    source = path.join(dir, 'Harbor Charts.pdf')
    await writeFile(source, book())
    db = await freshDatabase()
    app = createApp(db)
    me = await userWithToken('reader', 'user')
    other = await userWithToken('other', 'user')
    workId = (await addWork(db, { title: 'Harbor Charts', editions: [{ format: 'ebook', holdings: [{ kind: 'local', files: [{ path: source, mime: 'application/pdf' }] }] }] })).get('id') as string
    const file = (await File.findOne({ where: { path: source } }))!
    fileId = file.get('id') as string
    holdingId = file.get('holdingId') as string
    expect(await Holding.count({ include: [{ model: Edition, as: 'edition', required: true, where: { workId } }] })).toBe(1)
  })
  afterAll(async () => {
    await db.close()
    await rm(dir, { recursive: true, force: true })
  })

  const uri = () => `/api/v2/files/${fileId}/with-notes`
  const binary = (req: request.Test) => req.buffer(true).parse((res, done) => {
    const parts: Buffer[] = []
    res.on('data', (c: Buffer) => parts.push(c))
    res.on('end', () => done(null, Buffer.concat(parts)))
  })

  it('has nothing to give until something is marked', async () => {
    expect((await request(app).get(uri())).status).toBe(401)
    expect((await request(app).get(uri()).set(me.auth)).status).toBe(409)
  })

  it('gives each person a copy with their own marks and leaves the book alone', async () => {
    const original = await readFile(source)
    const add = (who: typeof me, body: Record<string, unknown>) => request(app).post('/api/v2/annotations').set(who.auth).send({ workId, holdingId, ...body })
    expect((await add(me, { kind: 'highlight', locator: 'page:1', text: 'Harbor', note: 'Mine', data: { rects: [[40, 50, 100, 12]] } })).status).toBe(201)
    expect((await add(me, { kind: 'note', locator: 'page:2', note: 'Turn here', data: { at: [30, 30] } })).status).toBe(201)
    expect((await add(me, { kind: 'drawing', locator: 'page:3', externalKey: `ink:${holdingId}:3`, data: { strokes: [{ color: '#d33a2c', width: 2, tool: 'pen', points: [1, 1, 9, 9] }] } })).status).toBe(201)
    // A highlight in an EPUB sits at a place in the text, not on a page, and one with no boxes can't be drawn.
    expect((await add(me, { kind: 'highlight', locator: 'page:1', text: 'From a device' })).status).toBe(201)
    expect((await add(other, { kind: 'highlight', locator: 'page:1', data: { rects: [[1, 2, 3, 4]] } })).status).toBe(201)

    const res = await binary(request(app).get(uri()).set(me.auth))
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('application/pdf')
    expect(res.headers['content-disposition']).toContain('Harbor Charts (with notes).pdf')
    const pages = await annotsOf(res.body as Buffer)
    expect(pages.map((p) => p.map(subtype))).toEqual([['Highlight'], ['Text'], ['Ink']])
    expect((await readFile(source)).equals(original)).toBe(true)

    const theirs = await annotsOf((await binary(request(app).get(uri()).set(other.auth))).body as Buffer)
    expect(theirs.map((p) => p.length)).toEqual([1, 0, 0])
  })

  it('is a download, so it follows the downloads switch', async () => {
    await User.update({ canDownload: false }, { where: { id: other.user.get('id') } })
    expect((await request(app).get(uri()).set(other.auth)).status).toBe(403)
    expect((await request(app).get(`/api/v2/files/${workId}/with-notes`).set(me.auth)).status).toBe(404)
  })
})
