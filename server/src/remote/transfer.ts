import { createWriteStream } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const QUIET = 120_000

/** Writes what an address sends into a new file. A stalled download ends after a while; a slow one is left alone. */
export async function download(open: (signal: AbortSignal) => Promise<Response>, to: string, signal?: AbortSignal): Promise<void> {
  const stall = new AbortController()
  const stop = () => stall.abort(new Error('The other computer stopped sending'))
  let timer = setTimeout(stop, QUIET)
  try {
    const res = await open(AbortSignal.any([stall.signal, ...(signal ? [signal] : [])]))
    if (!res.ok || !res.body) throw new Error(`The other computer answered with an error (${res.status})`)
    const source = Readable.fromWeb(res.body as never)
    source.on('data', () => {
      clearTimeout(timer)
      timer = setTimeout(stop, QUIET)
    })
    await pipeline(source, createWriteStream(to))
  } finally {
    clearTimeout(timer)
  }
}
