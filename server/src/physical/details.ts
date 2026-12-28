import type { Holding } from '../model/index.js'

export interface CopyFields {
  boughtOn?: string | null
  price?: number | null
  currency?: string | null
  signed?: boolean
  firstEdition?: boolean
  note?: string | null
}

const blank = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && !v.trim())

/** Checks what was typed about a copy. Only the fields given come back, so a change leaves the rest. */
export function copyFields(input: Record<string, unknown>): CopyFields {
  const out: CopyFields = {}
  if (input.boughtOn !== undefined) {
    const text = blank(input.boughtOn) ? null : String(input.boughtOn).trim()
    const date = text ? new Date(`${text}T00:00:00Z`) : null
    // Turning it back into text catches days such as 30 February.
    if (text && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(+date!) || date!.toISOString().slice(0, 10) !== text)) throw new Error('Give the date bought as year-month-day')
    out.boughtOn = text
  }
  if (input.price !== undefined) {
    const price = blank(input.price) ? null : Number(input.price)
    if (price !== null && !(price >= 0 && price <= 1e9)) throw new Error('That is not a price')
    out.price = price
  }
  if (input.currency !== undefined) {
    const code = blank(input.currency) ? null : String(input.currency).trim().toUpperCase()
    if (code && !/^[A-Z]{3}$/.test(code)) throw new Error('Give the currency as three letters, such as USD or EUR')
    out.currency = code
  }
  for (const key of ['signed', 'firstEdition'] as const) if (input[key] !== undefined) out[key] = input[key] === true
  if (input.note !== undefined) {
    const note = blank(input.note) ? null : String(input.note).trim()
    if (note && note.length > 1000) throw new Error('Keep the note under 1000 characters')
    out.note = note
  }
  return out
}

export const copyFieldsOf = (h: Holding) => ({
  boughtOn: (h.get('boughtOn') as string | null) ?? null,
  price: (h.get('price') as number | null) ?? null,
  currency: (h.get('currency') as string | null) ?? null,
  signed: !!h.get('signed'),
  firstEdition: !!h.get('firstEdition'),
  note: (h.get('note') as string | null) ?? null
})
