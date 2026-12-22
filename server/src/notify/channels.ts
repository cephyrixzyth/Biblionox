import { createHmac } from 'node:crypto'
import { decrypt, encrypt, MASK } from '../acquisition/secrets.js'
import type { ChannelKind } from '../model/index.js'
import { sendMail } from '../sync/send.js'
import type { NotifyEvent } from './events.js'
import { assertPublicUrl } from '../net/guard.js'

export interface Message {
  event: NotifyEvent
  title: string
  body: string | null
  level: 'info' | 'warning' | 'error'
  /** A full URL to open, when the server knows its public address. */
  url: string | null
  at: string
}

interface Field {
  required?: boolean
  secret?: boolean
  kind?: 'url' | 'email' | 'text'
  default?: string
}

/** What each kind of channel needs. Secret fields are stored encrypted and shown masked. */
export const CHANNEL_FIELDS: Record<ChannelKind, Record<string, Field>> = {
  webhook: { url: { required: true, secret: true, kind: 'url' }, secret: { secret: true } },
  ntfy: { server: { kind: 'url', default: 'https://ntfy.sh' }, topic: { required: true }, token: { secret: true } },
  apprise: { url: { required: true, kind: 'url' }, key: {}, urls: { secret: true } },
  discord: { url: { required: true, secret: true, kind: 'url' } },
  gotify: { server: { required: true, kind: 'url' }, token: { required: true, secret: true } },
  email: { address: { required: true, kind: 'email' } }
}

const bad = (message: string) => Object.assign(new Error(message), { name: 'BadInput' })

/** Checks submitted settings and encrypts the secret ones. A masked value keeps the stored secret. */
export async function sealConfig(kind: ChannelKind, input: unknown, stored: Record<string, string> = {}): Promise<Record<string, string>> {
  const raw = (input ?? {}) as Record<string, unknown>
  const out: Record<string, string> = {}
  for (const [name, f] of Object.entries(CHANNEL_FIELDS[kind])) {
    let v = typeof raw[name] === 'string' ? (raw[name] as string).trim() : ''
    if (f.secret && v === MASK && stored[name]) {
      out[name] = stored[name]
      continue
    }
    if (!v && f.default) v = f.default
    if (!v) {
      if (f.required) throw bad(`${name} is needed`)
      continue
    }
    if (f.kind === 'url' && !/^https?:\/\/[^\s]+$/i.test(v)) throw bad(`${name} must be an http or https address`)
    if (f.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw bad(`${name} must be an email address`)
    if (kind === 'ntfy' && name === 'topic' && !/^[\w-]{1,64}$/.test(v)) throw bad('A topic is letters, numbers, - and _ only')
    out[name] = f.secret ? await encrypt(v.slice(0, 2000)) : v.slice(0, 2000)
  }
  return out
}

/** The settings as the API shows them: secrets masked. */
export function maskedConfig(kind: ChannelKind, stored: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, f] of Object.entries(CHANNEL_FIELDS[kind])) if (stored[name]) out[name] = f.secret ? MASK : stored[name]
  return out
}

async function open(kind: ChannelKind, stored: Record<string, string>) {
  const out: Record<string, string> = {}
  for (const [name, f] of Object.entries(CHANNEL_FIELDS[kind])) if (stored[name]) out[name] = f.secret ? await decrypt(stored[name]) : stored[name]
  return out
}

async function post(url: string, body: unknown, headers: Record<string, string> = {}, allowPrivate = false) {
  // An admin may point a channel at something on the home network (their own ntfy, say); other
  // people's channels may only reach the internet.
  await assertPublicUrl(url, { allowPrivate })
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'Biblionox', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error'
  })
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`)
}

const trimSlash = (u: string) => u.replace(/\/+$/, '')
const PRIORITY = { info: 3, warning: 4, error: 5 } as const

/** Sends one message through one channel. Throws when the far end refuses it. */
export async function sendThrough(kind: ChannelKind, stored: Record<string, string>, m: Message, options: { allowPrivate?: boolean } = {}): Promise<void> {
  const send = (url: string, body: unknown, headers: Record<string, string> = {}) => post(url, body, headers, options.allowPrivate)
  const c = await open(kind, stored)
  const text = m.body ?? ''
  switch (kind) {
    case 'webhook': {
      const payload = JSON.stringify({ event: m.event, title: m.title, body: m.body, level: m.level, url: m.url, at: m.at })
      const headers: Record<string, string> = {}
      // Lets the receiver check the message came from this server.
      if (c.secret) headers['x-biblionox-signature'] = `sha256=${createHmac('sha256', c.secret).update(payload).digest('hex')}`
      return send(c.url, payload, headers)
    }
    case 'ntfy':
      return send(
        trimSlash(c.server),
        { topic: c.topic, title: m.title, message: text || m.title, priority: PRIORITY[m.level], tags: m.level === 'info' ? ['books'] : ['warning'], ...(m.url ? { click: m.url } : {}) },
        c.token ? { authorization: `Bearer ${c.token}` } : {}
      )
    case 'apprise': {
      const type = m.level === 'error' ? 'failure' : m.level
      const body = { title: m.title, body: text || m.title, type, ...(c.urls ? { urls: c.urls } : {}) }
      return send(`${trimSlash(c.url)}/notify${c.key ? `/${encodeURIComponent(c.key)}` : ''}`, body)
    }
    case 'discord':
      return send(c.url, {
        username: 'Biblionox',
        embeds: [{ title: m.title.slice(0, 256), description: text.slice(0, 4000) || undefined, url: m.url ?? undefined, color: m.level === 'error' ? 0xd04040 : m.level === 'warning' ? 0xe0a020 : 0x6a5acd, timestamp: m.at }]
      })
    case 'gotify':
      return send(
        `${trimSlash(c.server)}/message`,
        { title: m.title, message: text || m.title, priority: m.level === 'info' ? 4 : 8, ...(m.url ? { extras: { 'client::notification': { click: { url: m.url } } } } : {}) },
        { 'x-gotify-key': c.token }
      )
    case 'email':
      await sendMail({ to: c.address, subject: m.title, text: `${text}${m.url ? `\n\n${m.url}` : ''}\n\nSent by Biblionox.` })
      return
  }
}
