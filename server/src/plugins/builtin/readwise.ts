import type { Plugin, PluginManifest, Tracker, TrackerContext, TrackerHighlight } from '@biblionox/sdk'
import { USER_AGENT } from './meta-util.js'
import { done, notSupported, tokenFrom } from './tracker-util.js'

export const manifest: PluginManifest = {
  id: 'builtin.readwise',
  name: 'Readwise',
  version: '1.0.0',
  sdk: 1,
  description: 'Sends your highlights and notes to Readwise as you make them. Uses the access token from readwise.io/access_token.',
  provides: ['tracker'],
  permissions: ['network', 'secrets'],
  tracker: { kinds: ['book', 'audiobook', 'comic', 'manga'], highlights: true },
  connectionSettings: {
    type: 'object',
    properties: { token: { type: 'string', title: 'Access token (readwise.io/access_token)', secret: true } },
    required: ['token']
  },
  homepage: 'https://readwise.io'
}

const API = 'https://readwise.io/api/v2'
const base = (ctx: TrackerContext) => ctx.endpoints?.api ?? API
const BATCH = 100

async function check(ctx: TrackerContext, token: string) {
  const res = await fetch(`${base(ctx)}/auth/`, { headers: { Authorization: `Token ${token}`, 'User-Agent': USER_AGENT } })
  if (res.status !== 204 && !res.ok) throw new Error(`Readwise refused the token (${res.status})`)
}

const token = (ctx: TrackerContext) => (ctx.credentials as { token?: string } | undefined)?.token ?? tokenFrom({ token: ctx.settings.token as string })

/** The body Readwise's highlight API takes for one highlight. */
export function toReadwise(h: TrackerHighlight) {
  return {
    text: h.text.slice(0, 8191),
    title: h.title.slice(0, 511),
    author: h.author?.slice(0, 1024),
    source_type: 'biblionox',
    category: 'books',
    note: h.note?.slice(0, 8191) || undefined,
    location: h.location,
    location_type: h.location !== undefined ? (h.locationType ?? 'order') : undefined,
    highlighted_at: h.highlightedAt
  }
}

export const tracker: Tracker = {
  async begin(ctx) {
    const t = token(ctx)
    if (!t) throw new Error('Paste your Readwise access token')
    await check(ctx, t)
    return done({ token: t })
  },
  async finish(ctx, input) {
    const t = tokenFrom(input) ?? token(ctx)
    if (!t) throw new Error('Paste your Readwise access token')
    await check(ctx, t)
    return done({ token: t })
  },
  async test(ctx) {
    await check(ctx, token(ctx)!)
    return { ok: true }
  },
  search: notSupported('book search'),
  library: notSupported('reading lists'),
  update: notSupported('reading status'),
  async pushHighlights(ctx, highlights) {
    const t = token(ctx)
    if (!t) throw new Error('Link the Readwise account first')
    let sent = 0
    for (let i = 0; i < highlights.length; i += BATCH) {
      const batch = highlights.slice(i, i + BATCH).filter((h) => h.text.trim())
      if (!batch.length) continue
      const res = await fetch(`${base(ctx)}/highlights/`, {
        method: 'POST',
        headers: { Authorization: `Token ${t}`, 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
        body: JSON.stringify({ highlights: batch.map(toReadwise) })
      })
      if (res.status === 429) throw new Error('Readwise asked us to slow down; the rest go on the next sync')
      if (!res.ok) throw new Error(`Readwise answered ${res.status}`)
      sent += batch.length
    }
    return { sent }
  }
}

const plugin: Plugin = {
  register(api) {
    api.register('tracker', tracker)
  }
}
export default plugin
