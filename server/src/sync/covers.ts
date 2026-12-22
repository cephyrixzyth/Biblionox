import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { sha256 } from './devices.js'
import { cacheDir } from './kepub.js'

const IMAGE_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }

/** Finds the cover image inside EPUB bytes: the cover-image item, or the item a "cover" meta names. */
export function epubCover(epub: Uint8Array): { data: Uint8Array; type: string } | null {
  const files = unzipSync(epub, { filter: (f) => f.name === 'META-INF/container.xml' || f.name.endsWith('.opf') })
  const container = files['META-INF/container.xml']
  const opfPath = container && /full-path\s*=\s*"([^"]+)"/.exec(strFromU8(container))?.[1]
  if (!opfPath || !files[opfPath]) return null
  const opf = strFromU8(files[opfPath])
  const items = (opf.match(/<(?:\w+:)?item\b[^>]*>/g) ?? []).map((tag) => ({
    id: /\bid\s*=\s*"([^"]+)"/.exec(tag)?.[1],
    href: /href\s*=\s*"([^"]+)"/.exec(tag)?.[1],
    type: /media-type\s*=\s*"([^"]+)"/.exec(tag)?.[1] ?? '',
    props: /properties\s*=\s*"([^"]+)"/.exec(tag)?.[1] ?? ''
  }))
  const metaCover = /<(?:\w+:)?meta\b[^>]*name\s*=\s*"cover"[^>]*>/.exec(opf)?.[0]
  const coverId = metaCover && /content\s*=\s*"([^"]+)"/.exec(metaCover)?.[1]
  const item =
    items.find((i) => i.props.split(/\s+/).includes('cover-image')) ??
    items.find((i) => coverId && i.id === coverId && i.type.startsWith('image/')) ??
    items.find((i) => i.type.startsWith('image/') && /cover/i.test(`${i.id} ${i.href}`))
  if (!item?.href) return null
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''
  const name = path.posix.normalize(dir + decodeURIComponent(item.href))
  const data = unzipSync(epub, { filter: (f) => f.name === name })[name]
  if (!data) return null
  const ext = name.split('.').pop()!.toLowerCase()
  return { data, type: item.type.startsWith('image/') ? item.type : (IMAGE_TYPES[ext] ?? 'image/jpeg') }
}

/** The cover of an EPUB on disk, cached after the first read. Null when it has none. */
export async function coverFor(epubPath: string): Promise<{ path: string; type: string } | null> {
  let info
  try {
    info = await stat(epubPath)
  } catch {
    return null
  }
  const key = sha256(`cover\0${epubPath}\0${info.size}\0${info.mtimeMs}`)
  const dir = path.join(cacheDir(), 'covers')
  for (const [ext, type] of Object.entries(IMAGE_TYPES)) {
    const p = path.join(dir, `${key}.${ext}`)
    try {
      await stat(p)
      return { path: p, type }
    } catch {
      // Try the next type.
    }
  }
  const none = path.join(dir, `${key}.none`)
  try {
    await stat(none)
    return null
  } catch {
    // Not looked at yet.
  }
  // A Kobo asks for the same cover in several sizes at once: they share one reading of the book,
  // and the picture only takes its name once it is whole, so none of them is sent half a file.
  let job = reading.get(key)
  if (!job) {
    job = (async () => {
      await mkdir(dir, { recursive: true })
      let cover: ReturnType<typeof epubCover> = null
      try {
        cover = epubCover(new Uint8Array(await readFile(epubPath)))
      } catch {
        cover = null
      }
      if (!cover) {
        await writeFile(none, '')
        return null
      }
      const ext = Object.entries(IMAGE_TYPES).find(([, t]) => t === cover!.type)?.[0] ?? 'jpg'
      const p = path.join(dir, `${key}.${ext}`)
      const tmp = `${p}.${randomUUID()}.tmp`
      await writeFile(tmp, cover.data)
      await rename(tmp, p)
      return { path: p, type: IMAGE_TYPES[ext] }
    })().finally(() => reading.delete(key))
    reading.set(key, job)
  }
  return job
}

const reading = new Map<string, Promise<{ path: string; type: string } | null>>()
