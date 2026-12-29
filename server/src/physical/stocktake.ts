import { parseCode } from './isbn.js'

interface Copy {
  id: string
  isbn: unknown
  shelfId: unknown
  loan: unknown
}

/**
 * Compares what was scanned on a shelf with what should be there. A book's own barcode is the same
 * on every copy, so each scan of it stands for one copy, one from this shelf first.
 */
export function compareShelf<T extends Copy>(copies: T[], shelfId: string, codes: string[]) {
  const seen = new Set<string>()
  const scanned: T[] = []
  const unknown: string[] = []
  const take = (copy: T) => (seen.add(copy.id), scanned.push(copy))
  const isbns: string[] = []
  // Labels name one copy exactly, so they are placed before the barcodes that could be any of them.
  for (const raw of codes) {
    const code = parseCode(raw)
    if (code.kind === 'isbn') isbns.push(code.value)
    else {
      const copy = code.kind === 'copy' ? copies.find((c) => c.id === code.value) : undefined
      if (!copy) unknown.push(code.value)
      else if (!seen.has(copy.id)) take(copy)
    }
  }
  for (const isbn of isbns) {
    const all = copies.filter((c) => typeof c.isbn === 'string' && parseCode(c.isbn).value === isbn)
    const free = all.filter((c) => !seen.has(c.id))
    const copy = free.find((c) => c.shelfId === shelfId && !c.loan) ?? free.find((c) => c.shelfId === shelfId) ?? free[0]
    if (copy) take(copy)
    else if (!all.length) unknown.push(isbn)
  }
  const absent = copies.filter((c) => c.shelfId === shelfId && !seen.has(c.id))
  return {
    found: scanned.filter((c) => c.shelfId === shelfId),
    misplaced: scanned.filter((c) => c.shelfId !== shelfId),
    missing: absent.filter((c) => !c.loan),
    lent: absent.filter((c) => c.loan),
    unknown: [...new Set(unknown)]
  }
}
