import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Device, type DeviceKind } from '../model/index.js'

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

/** A URL-safe random token, shown to the user once and stored only as a hash. */
export function newToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url')
}

/**
 * A sync password that is easy to type on an e-reader keyboard: four groups of five
 * lowercase letters and digits, about 100 bits.
 */
export function newSyncPassword(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789'
  const bytes = randomBytes(20)
  let out = ''
  for (let i = 0; i < 20; i++) {
    if (i && i % 5 === 0) out += '-'
    out += alphabet[bytes[i] % alphabet.length]
  }
  return out
}

export const md5 = (value: string | Buffer) => createHash('md5').update(value).digest('hex')

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export interface CreatedDevice {
  device: Device
  /** The URL token, returned once. */
  token: string
  /** For kosync devices: the password to type into KOReader, returned once. */
  password?: string
}

export async function createDevice(userId: string, kind: DeviceKind, name: string, settings: Record<string, unknown> = {}): Promise<CreatedDevice> {
  const token = newToken()
  let password: string | undefined
  let secretHash: string | null = null
  if (kind === 'kosync') {
    password = newSyncPassword()
    // KOReader sends the MD5 of the password; we keep a hash of that.
    secretHash = sha256(md5(password))
  }
  const device = await Device.create({ userId, kind, name, tokenHash: sha256(token), secretHash, settings })
  return { device, token, password }
}

/** Finds a device by the token in its URL, and notes that it was seen. */
export async function deviceFromToken(token: string, kind?: DeviceKind): Promise<Device | null> {
  if (!token || token.length > 200) return null
  const device = await Device.findOne({ where: { tokenHash: sha256(token), ...(kind ? { kind } : {}) } })
  if (device) await touch(device)
  return device
}

/** Updates lastSeenAt at most once a minute, so busy sync traffic doesn't write on every call. */
export async function touch(device: Device) {
  const seen = device.get('lastSeenAt') as Date | null
  if (!seen || Date.now() - seen.getTime() > 60_000) await device.update({ lastSeenAt: new Date() })
}

export function deviceJson(d: Device) {
  const { kind } = d.get() as { kind: DeviceKind }
  const settings = { ...(d.get('settings') as Record<string, unknown>) }
  return {
    id: d.get('id'),
    kind,
    name: d.get('name'),
    settings,
    lastSeenAt: d.get('lastSeenAt'),
    createdAt: d.get('createdAt')
  }
}
