import { createHash } from 'node:crypto'
import { Op } from 'sequelize'
import { Edition, Holding, Room, Shelf, Work } from '../model/index.js'
import { parseCsv } from '../trackers/history.js'
import { addPhysicalCopy } from './catalogue.js'
import { copyFields, type CopyFields } from './details.js'
import { isbn13to10, parseCode } from './isbn.js'
import { UUID } from '../ids.js'

const HEADERS = ['copy_id', 'isbn', 'barcode', 'title', 'authors', 'room', 'shelf', 'condition', 'bought_on', 'price', 'currency', 'signed', 'first_edition', 'note'] as const

function stableCopyId(value: string): string {
  if (!value || value.length > 255) return ''
  const code = parseCode(value)
  if (code.kind === 'copy') return code.value.toLowerCase()
  if (UUID.test(value)) return value.toLowerCase()
  const hex = createHash('sha256').update('biblionox:physical-copy:v1\0').update(value).digest('hex')
  const variant = ((Number.parseInt(hex[16], 16) & 3) | 8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const YES = /^(yes|true|1|y)$/i

const unescapeCell = (value: string) => /^'['=+@-]/.test(value) ? value.slice(1) : value

export async function previewPhysicalCsv(input: unknown) {
  if (typeof input !== 'string' || !input.length) throw new Error('Choose a physical book CSV')
  const [headers, ...rows] = parseCsv(input)
  if (!headers || rows.length > 500 || new Set(headers).size !== headers.length || !['copy_id', 'isbn', 'title'].every((header) => headers.includes(header))) {
    throw new Error('A physical book CSV needs copy_id, isbn and title columns and at most 500 copies')
  }
  const read = (row: string[], header: typeof HEADERS[number]) => unescapeCell(row[headers.indexOf(header)]?.trim() ?? '')
  const seen = new Set<string>()
  const locations = await Shelf.findAll({ include: [{ model: Room, as: 'room' }] })
  const result = []
  for (const [index, row] of rows.entries()) {
    const id = stableCopyId(read(row, 'copy_id') || read(row, 'barcode'))
    const isbnText = read(row, 'isbn')
    const isbnCode = parseCode(isbnText)
    const isbn = isbnCode.kind === 'isbn' ? isbnCode.value : ''
    const title = read(row, 'title')
    const authors = read(row, 'authors').split(/[|;]/).map((name) => name.trim()).filter(Boolean)
    const condition = read(row, 'condition')
    const room = read(row, 'room')
    const shelf = read(row, 'shelf')
    const shelves = shelf ? locations.filter((item) => item.get('name') === shelf && (!room || (item.get('room') as Room).get('name') === room)) : []
    let problem = ''
    let exists = false
    // These columns may be left out altogether, as in a file from before they existed.
    let details: CopyFields = {}
    try {
      details = copyFields({
        boughtOn: read(row, 'bought_on'),
        price: read(row, 'price'),
        currency: read(row, 'currency'),
        signed: YES.test(read(row, 'signed')),
        firstEdition: YES.test(read(row, 'first_edition')),
        note: read(row, 'note')
      })
    } catch (err) {
      problem = (err as Error).message
    }
    if (problem) {
      // Keep the reason found above.
    } else if (!UUID.test(id) || seen.has(id)) problem = 'Copy ID is missing, invalid, or repeated'
    else if (row.length !== headers.length || !title || title.length > 500 || condition.length > 40 || authors.some((name) => name.length > 255)) problem = 'Check the title, row columns and field lengths'
    else if (isbnText && !isbn) problem = 'Invalid ISBN'
    else if ((room || shelf) && shelves.length !== 1) problem = 'Choose an existing, unambiguous room and shelf'
    else {
      const holding = await Holding.findByPk(id)
      exists = holding?.get('kind') === 'physical'
      if (holding && !exists) problem = 'That ID belongs to another kind of holding'
      if (!holding && isbn) {
        const editions = await Edition.findAll({ where: { isbn: { [Op.in]: [isbn, isbn13to10(isbn)].filter(Boolean) } } })
        const papers = editions.filter((edition) => edition.get('format') === 'physical')
        if (papers.length > 1 || new Set(editions.map((edition) => edition.get('workId'))).size > 1) problem = 'ISBN matches more than one catalog record'
      }
    }
    seen.add(id)
    result.push({ row: index + 2, id, title, isbn, authors, room, shelf, shelfId: shelves[0]?.get('id') as string | undefined, condition, details, status: problem ? 'error' : exists ? 'existing' : 'ready', problem })
  }
  return result
}

export async function importPhysicalCsv(csv: unknown, selection: unknown) {
  const rows = await previewPhysicalCsv(csv)
  if (!Array.isArray(selection) || selection.some((index) => !Number.isInteger(index) || !rows.some((row) => row.row === index && row.status !== 'error'))) {
    throw new Error('Choose valid rows from the preview')
  }
  const results = []
  for (const row of rows.filter((entry) => selection.includes(entry.row))) {
    if (row.status === 'existing') {
      results.push({ row: row.row, id: row.id, status: 'existing' })
      continue
    }
    try {
      await addPhysicalCopy(Work.sequelize!, { title: row.title, isbn: row.isbn || undefined, authors: row.authors, condition: row.condition || undefined, shelfId: row.shelfId, ...row.details }, row.id)
      results.push({ row: row.row, id: row.id, status: 'added' })
    } catch (err) {
      results.push({ row: row.row, id: row.id, status: 'error', problem: (err as Error).message })
    }
  }
  return results
}

export function physicalCsv(rows: { id: string; isbn: unknown; title: string; authors: string; room: string | null; shelf: string | null; condition: unknown; boughtOn?: unknown; price?: unknown; currency?: unknown; signed?: boolean; firstEdition?: boolean; note?: unknown }[]) {
  const cell = (value: unknown) => {
    const text = String(value ?? '')
    const escaped = /^[\s]*['=+@-]/.test(text) ? `'${text.trimStart()}` : text
    return `"${escaped.replace(/"/g, '""')}"`
  }
  return HEADERS.join(',') + '\r\n' + rows.map((row) => [row.id, row.isbn, '', row.title, row.authors, row.room, row.shelf, row.condition, row.boughtOn, row.price, row.currency, row.signed ? 'yes' : '', row.firstEdition ? 'yes' : '', row.note].map(cell).join(',') + '\r\n').join('')
}
