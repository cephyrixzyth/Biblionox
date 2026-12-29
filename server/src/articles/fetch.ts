import { sniffImage } from '../comics/download.js'
import { guardedFetch } from '../net/guard.js'

/** How Biblionox names itself to the sites it asks. */
export const AGENT = 'Biblionox (self-hosted library)'
const LARGEST_PAGE = 10 * 1024 * 1024
const LARGEST_PICTURE = 8 * 1024 * 1024
const ALL_PICTURES = 60 * 1024 * 1024

async function body(res: Response, limit: number): Promise<Uint8Array | null> {
  if (Number(res.headers.get('content-length') ?? 0) > limit) return null
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += part.length
    if (size > limit) return null
    parts.push(part)
  }
  return new Uint8Array(Buffer.concat(parts))
}

/** A web page's text in the alphabet it says it is in, and the address it came from in the end. */
export async function fetchPage(url: string, signal?: AbortSignal): Promise<{ html: string; url: string }> {
  const timeout = AbortSignal.timeout(30_000)
  let res: Response
  try {
    res = await guardedFetch(url, { headers: { 'User-Agent': AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  } catch (err) {
    if ((err as Error).name === 'BadInput') throw err
    throw new Error(timeout.aborted ? 'The page took too long to answer' : `The page could not be reached (${(err as Error).message})`, { cause: err })
  }
  if (res.status === 401 || res.status === 402 || res.status === 403) throw new Error(`The site won't show this page to Biblionox (${res.status})`)
  if (!res.ok) throw new Error(res.status === 404 || res.status === 410 ? `There is no page at that address (${res.status})` : `The site answered ${res.status}`)
  const type = res.headers.get('content-type') ?? ''
  if (type && !/html|xml|text\/plain/i.test(type)) throw new Error(`That address is not a web page (${type.split(';')[0]})`)
  const data = await body(res, LARGEST_PAGE)
  if (!data) throw new Error('The page is larger than 10 MB')
  const named = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ?? /charset\s*=\s*["']?([\w-]+)/i.exec(Buffer.from(data.subarray(0, 4096)).toString('latin1'))?.[1] ?? 'utf-8'
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(named)
  } catch {
    decoder = new TextDecoder()
  }
  return { html: decoder.decode(data), url: res.url || url }
}

const EXT = new Set(['jpg', 'png', 'gif', 'webp'])

/** Fetches pictures for a book. One that can't be had, or that readers can't show, is left out. */
export async function fetchPictures(list: { name: string; url: string }[], prefix: string, signal?: AbortSignal): Promise<Map<string, { file: string; data: Uint8Array }>> {
  const out = new Map<string, { file: string; data: Uint8Array }>()
  let total = 0
  for (const [i, p] of list.entries()) {
    if (signal?.aborted || total >= ALL_PICTURES) break
    try {
      const res = await guardedFetch(p.url, { headers: { 'User-Agent': AGENT }, signal: AbortSignal.timeout(20_000) })
      const data = res.ok ? await body(res, LARGEST_PICTURE) : null
      const ext = data && sniffImage(data)
      if (!data || !ext || !EXT.has(ext)) continue
      total += data.length
      out.set(p.name, { file: `images/${prefix}${i + 1}.${ext}`, data })
    } catch {
      // The text is worth having without it.
    }
  }
  return out
}

/** The HTML with each picture under its name in the book. */
export const withPictures = (html: string, pictures: ReadonlyMap<string, { file: string }>) => html.replace(/(<img\b[^>]*?\ssrc=")(bnx-picture-\d+)"/g, (all, before: string, name: string) => (pictures.has(name) ? `${before}${pictures.get(name)!.file}"` : all))
