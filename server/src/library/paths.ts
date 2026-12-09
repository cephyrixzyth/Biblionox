import { createHash } from 'node:crypto'

/** Stable key for a file path; used for the unique index because full paths can be very long. */
export function pathHash(p: string): string {
  return createHash('sha256').update(p.normalize('NFC')).digest('hex')
}
