/** What a scanned or typed code turned out to be. */
export interface ParsedCode {
  kind: 'isbn' | 'copy' | 'other'
  /** ISBN-13 for books, holding id for our own labels, the raw text otherwise. */
  value: string
  isbn10?: string
}

const COPY_LABEL = /\/copy\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i

export function isbn13Valid(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false
  const sum = [...code].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0)
  return sum % 10 === 0
}

export function isbn10Valid(code: string): boolean {
  if (!/^\d{9}[\dX]$/.test(code)) return false
  const sum = [...code].reduce((s, d, i) => s + (d === 'X' ? 10 : Number(d)) * (10 - i), 0)
  return sum % 11 === 0
}

export function isbn10to13(code: string): string {
  const body = '978' + code.slice(0, 9)
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0)
  return body + ((10 - (sum % 10)) % 10)
}

export function isbn13to10(code: string): string | undefined {
  if (!code.startsWith('978')) return undefined
  const body = code.slice(3, 12)
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (10 - i), 0)
  const check = (11 - (sum % 11)) % 11
  return body + (check === 10 ? 'X' : String(check))
}

/**
 * Makes sense of a barcode or typed code: an ISBN-10 or ISBN-13 (with or without hyphens), a
 * book EAN with a 5-digit price add-on, or one of our own copy labels.
 */
export function parseCode(raw: string): ParsedCode {
  const text = raw.trim()
  const label = COPY_LABEL.exec(text)
  if (label) return { kind: 'copy', value: label[1].toLowerCase() }
  let digits = text.toUpperCase().replace(/^ISBN(?:-1[03])?:?\s*/, '').replace(/[\s-]/g, '')
  // Book barcodes often carry a 2- or 5-digit add-on after the EAN.
  if (/^97[89]\d{12}$/.test(digits) || /^97[89]\d{15}$/.test(digits)) digits = digits.slice(0, 13)
  if (isbn13Valid(digits) && /^97[89]/.test(digits)) return { kind: 'isbn', value: digits, isbn10: isbn13to10(digits) }
  if (isbn10Valid(digits)) return { kind: 'isbn', value: isbn10to13(digits), isbn10: digits }
  return { kind: 'other', value: text }
}
