import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Request, Response } from 'express'
import { APP_NAME } from '../meta.js'
import type { Podcast } from '../model/index.js'
import { guardedFetch } from '../net/guard.js'
import { signOf } from './login.js'

/**
 * Passes on audio that needs the feed's sign-in, as the browser can't be sent there itself without
 * being told the password. A range asked for is asked for in turn, so seeking works.
 */
export async function relayAudio(show: Podcast, url: string, req: Request, res: Response): Promise<void> {
  const stop = new AbortController()
  res.on('close', () => stop.abort())
  const range = req.headers.range
  try {
    const got = await guardedFetch(url, { headers: { 'User-Agent': `${APP_NAME} podcast player`, ...(range && { Range: range }) }, signal: stop.signal }, { headersFor: await signOf(show) })
    const type = got.headers.get('content-type') ?? ''
    // Only sound and video: a page from another site must never be shown as one of ours.
    if (!got.ok || !got.body || !/^(audio\/|video\/|application\/(octet-stream|ogg))/i.test(type)) {
      await got.body?.cancel().catch(() => undefined)
      return void res.status(502).json({ error: `The episode server answered ${got.status}` })
    }
    res.status(got.status)
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = got.headers.get(h)
      if (v) res.set(h, v)
    }
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
    await pipeline(Readable.fromWeb(got.body as never), res)
  } catch (err) {
    if (stop.signal.aborted) return
    if (res.headersSent) return void res.destroy(err as Error)
    res.status(502).json({ error: 'The episode could not be reached' })
  }
}
