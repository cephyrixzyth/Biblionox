import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { SettingsSchema } from '@biblionox/sdk'
import { Setting } from '../model/index.js'

const PREFIX = 'enc:v1:'
/** What the API shows instead of a stored secret. Sending it back keeps the stored value. */
export const MASK = '••••••••'

let cached: Promise<Buffer> | null = null

/**
 * The key for connection secrets (API keys, passwords). SECRETS_KEY in the environment is best,
 * since the database alone then can't reveal them; without it a key is made and kept in the
 * settings table, which still keeps secrets out of backups of single tables and logs.
 * Callers that arrive together wait for the same key, so nothing is encrypted with one that is
 * replaced a moment later.
 */
function key(): Promise<Buffer> {
  cached ??= loadKey().catch((err: unknown) => {
    cached = null
    throw err
  })
  return cached
}

async function loadKey(): Promise<Buffer> {
  const fromEnv = process.env.SECRETS_KEY
  if (fromEnv) return createHash('sha256').update(fromEnv).digest()
  const row = await Setting.findByPk('secretsKey')
  let value = row?.get('value') as string | undefined
  if (!value) {
    value = randomBytes(32).toString('base64')
    await Setting.upsert({ key: 'secretsKey', value })
  }
  return Buffer.from(value, 'base64')
}

export function resetSecretsKeyCache() {
  cached = null
}

export async function encrypt(plain: string): Promise<string> {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', await key(), iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

export async function decrypt(stored: string): Promise<string> {
  if (!stored.startsWith(PREFIX)) return stored
  const raw = Buffer.from(stored.slice(PREFIX.length), 'base64')
  const decipher = createDecipheriv('aes-256-gcm', await key(), raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

const secretFields = (schema?: SettingsSchema) => Object.entries(schema?.properties ?? {}).filter(([, p]) => p.secret).map(([k]) => k)

/** Merges submitted settings over the stored ones, encrypting secret fields. A masked value keeps the old secret. */
export async function sealSettings(schema: SettingsSchema | undefined, submitted: Record<string, unknown>, stored: Record<string, unknown> = {}) {
  const out: Record<string, unknown> = {}
  const known = schema ? Object.keys(schema.properties) : Object.keys(submitted)
  for (const k of known) if (submitted[k] !== undefined) out[k] = submitted[k]
  for (const k of secretFields(schema)) {
    if (submitted[k] === MASK || submitted[k] === undefined) {
      if (stored[k] !== undefined) out[k] = stored[k]
    } else if (typeof submitted[k] === 'string' && submitted[k]) out[k] = await encrypt(submitted[k] as string)
    else delete out[k]
  }
  for (const r of schema?.required ?? []) if (out[r] === undefined || out[r] === '') throw new Error(`${schema?.properties[r]?.title ?? r} is needed`)
  return out
}

/** Settings with secrets decrypted, for passing to the plugin. */
export async function openSettings(schema: SettingsSchema | undefined, stored: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...stored }
  for (const k of secretFields(schema)) if (typeof out[k] === 'string') out[k] = await decrypt(out[k] as string)
  for (const [k, p] of Object.entries(schema?.properties ?? {})) if (out[k] === undefined && p.default !== undefined) out[k] = p.default
  return out
}

/** Settings for the API: secrets replaced by the mask. */
export function maskSettings(schema: SettingsSchema | undefined, stored: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...stored }
  for (const k of secretFields(schema)) if (out[k]) out[k] = MASK
  return out
}

/** A short fingerprint of the current key, so a changed SECRETS_KEY can be spotted and explained. */
export async function keyFingerprint(): Promise<string> {
  return createHash('sha256').update(await key()).digest('hex').slice(0, 16)
}
