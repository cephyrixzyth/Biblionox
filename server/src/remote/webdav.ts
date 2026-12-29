import { createWriteStream } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { XMLParser } from 'fast-xml-parser'
import { APP_NAME } from '../meta.js'
import { guardedFetch } from '../net/guard.js'
import { bad, DEEPEST, goodName, MOST_FILES, type RemoteFile, type RemoteSource } from './types.js'

const ASK = '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/><getcontentlength/><getlastmodified/><getetag/></prop></propfind>'
const LISTING_LIMIT = 50_000_000

type El = Record<string, unknown>
const list = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v])
const text = (v: unknown) => (typeof v === 'object' && v ? String((v as El)['#text'] ?? '') : String(v ?? '')).trim()

export interface DavEntry {
  /** The path part of its address, decoded. */
  at: string
  folder: boolean
  size: number
  modified: string
  etag: string
}

/** What a listing says is in a folder, the folder itself included. */
export function readListing(xml: string, base: string): DavEntry[] {
  const parser = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false })
  const root = (parser.parse(xml) as { multistatus?: { response?: El | El[] } | string }).multistatus
  if (root === undefined) throw bad('There is no WebDAV folder at that address')
  return list(typeof root === 'object' ? root.response : undefined).flatMap((r) => {
    // A property the server doesn't have comes in a part of its own that says so.
    const props = list(r.propstat as El | El[]).filter((p) => !p.status || /\s2\d\d(\s|$)/.test(text(p.status))).flatMap((p) => list(p.prop as El | El[]))
    const prop = (name: string) => props.map((p) => p[name]).find((v) => v !== undefined)
    try {
      const at = decodeURIComponent(new URL(text(r.href), base).pathname)
      const type = prop('resourcetype')
      return [{ at, folder: typeof type === 'object' && type !== null && 'collection' in type, size: Number(text(prop('getcontentlength'))) || 0, modified: text(prop('getlastmodified')), etag: text(prop('getetag')) }]
    } catch {
      return []
    }
  })
}

/** The address of something below a folder. */
const below = (base: string, path: string) => new URL(path.split('/').map(encodeURIComponent).join('/'), base).toString()

export function openWebdav(address: string, name: string | null, password: string): RemoteSource {
  const base = address.endsWith('/') ? address : `${address}/`
  const home = decodeURIComponent(new URL(base).pathname)
  const { origin } = new URL(base)
  const auth: Record<string, string> = name ? { Authorization: `Basic ${Buffer.from(`${name}:${password}`).toString('base64')}` } : {}
  // An admin chose the server, so it may be on the home network. The name and password go there and nowhere else.
  const options = { allowPrivate: true, headersFor: (u: string) => ({ 'User-Agent': APP_NAME, ...(new URL(u).origin === origin ? auth : {}) }) as Record<string, string> }

  const ask = async (path: string, signal?: AbortSignal): Promise<DavEntry[]> => {
    const url = path ? `${below(base, path)}/` : base
    const limits = [AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]
    let res: Response
    try {
      res = await guardedFetch(url, { method: 'PROPFIND', headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, body: ASK, signal: AbortSignal.any(limits) }, options)
    } catch (err) {
      throw bad(`Could not reach the other computer: ${(err as Error).message}`)
    }
    if (res.status === 401 || res.status === 403) throw bad('The other computer refused the name and password')
    if (res.status === 404) throw bad(path ? 'A folder went away while it was being read' : 'There is no such folder on the other computer')
    if (res.status !== 207) throw bad('There is no WebDAV folder at that address')
    const parts: Uint8Array[] = []
    let size = 0
    for await (const p of res.body as unknown as AsyncIterable<Uint8Array>) {
      if ((size += p.length) > LISTING_LIMIT) throw bad('There are too many files in one folder')
      parts.push(p)
    }
    return readListing(Buffer.concat(parts).toString('utf8'), res.url || url)
  }

  return {
    async list(signal) {
      const files: RemoteFile[] = []
      const folders: [path: string, depth: number][] = [['', 0]]
      for (let next = folders.shift(); next; next = folders.shift()) {
        const [path, depth] = next
        const own = home + (path ? `${path}/` : '')
        for (const e of await ask(path, signal)) {
          if (!e.at.startsWith(own)) continue
          const leaf = e.at.slice(own.length).replace(/\/$/, '')
          if (!goodName(leaf)) continue
          const at = path ? `${path}/${leaf}` : leaf
          if (e.folder) {
            if (depth < DEEPEST) folders.push([at, depth + 1])
            continue
          }
          const time = Date.parse(e.modified)
          files.push({ path: at, size: e.size, stamp: e.etag || e.modified, mtime: Number.isNaN(time) ? null : new Date(time) })
          if (files.length > MOST_FILES) throw bad('There are too many files on the other computer. Choose a smaller folder.')
        }
      }
      return files
    },
    async fetch(file, to, signal) {
      // A stalled download ends after a while; a slow one is left alone.
      const stall = new AbortController()
      let timer = setTimeout(() => stall.abort(new Error('The other computer stopped sending')), 120_000)
      try {
        const res = await guardedFetch(below(base, file.path), { signal: AbortSignal.any([stall.signal, ...(signal ? [signal] : [])]) }, options)
        if (!res.ok || !res.body) throw new Error(`The other computer answered with an error (${res.status})`)
        const source = Readable.fromWeb(res.body as never)
        source.on('data', () => {
          clearTimeout(timer)
          timer = setTimeout(() => stall.abort(new Error('The other computer stopped sending')), 120_000)
        })
        await pipeline(source, createWriteStream(to))
      } finally {
        clearTimeout(timer)
      }
    },
    close() {}
  }
}
