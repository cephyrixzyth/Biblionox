import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

// Time-based one-time codes (RFC 6238: SHA-1, 6 digits, 30-second steps), which every
// authenticator app understands.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const STEP_SECONDS = 30
const DIGITS = 6

export function base32Encode(buf: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]
  return out
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '')
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch)
    if (i < 0) throw new Error('Not a base32 secret')
    value = (value << 5) | i
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

/** A new secret, as the base32 text authenticator apps take. */
export const newTotpSecret = () => base32Encode(randomBytes(20))

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP_SECONDS)

export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest()
  const offset = mac[mac.length - 1] & 15
  const n = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS
  return String(n).padStart(DIGITS, '0')
}

/**
 * Checks a code against the current step and one step either side, for clocks a little apart.
 * Returns the step it matched, or null. A step at or before lastStep is refused, so a code
 * can't be used twice.
 */
export function verifyTotp(secret: string, code: string, lastStep: number | null, now = Date.now()): number | null {
  const given = code.replace(/\s/g, '')
  if (!/^\d{6}$/.test(given)) return null
  const at = currentStep(now)
  for (const step of [at, at - 1, at + 1]) {
    if (lastStep != null && step <= lastStep) continue
    const want = totpCode(secret, step)
    if (timingSafeEqual(Buffer.from(want), Buffer.from(given))) return step
  }
  return null
}

/** The link an authenticator app reads from a QR code. */
export function otpauthUrl(secret: string, account: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`)
  const q = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(STEP_SECONDS) })
  return `otpauth://totp/${label}?${q}`
}

// Recovery codes: ten one-time codes like "K7QM-2XRA", kept only as hashes.
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function newRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    let s = ''
    for (let i = 0; i < 8; i++) s += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]
    return `${s.slice(0, 4)}-${s.slice(4)}`
  })
}

export const hashRecoveryCode = (code: string) => createHash('sha256').update(code.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex')

/** Removes a matching recovery code from the list and returns the rest, or null when none match. */
export function useRecoveryCode(hashes: string[], code: string): string[] | null {
  const h = hashRecoveryCode(code)
  const i = hashes.indexOf(h)
  if (i < 0) return null
  return [...hashes.slice(0, i), ...hashes.slice(i + 1)]
}
