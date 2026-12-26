import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { unzipSync, zipSync, type Zippable } from 'fflate'
import { buildComicInfo, parseComicInfo, type ComicInfo } from '../comics/comicinfo.js'
import { probe, tool } from '../acquisition/media.js'
import { sniffImage } from '../comics/download.js'
import { Edition, File, Holding } from '../model/index.js'
import { epubCover } from '../sync/covers.js'
import { effectiveBook, type BookMeta } from './book-metadata.js'
import { copyMp4WithTags } from './mp4-tags.js'
import { loadWork } from './work-query.js'
import { offload } from '../jobs/offload.js'
import { guardedFetch } from '../net/guard.js'
import { TAGGED_AUDIO } from './media-types.js'

export type WriteOutcome = 'written' | 'unchanged' | 'skipped' | 'failed'

export interface FileWriteResult {
  fileId: string
  name: string
  outcome: WriteOutcome
  reason?: string
}

const ext = (p: string) => path.extname(p).slice(1).toLowerCase()
const AUDIO = TAGGED_AUDIO

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/* ------------------------------------------------------------------ covers */

export interface CoverImage {
  data: Uint8Array
  ext: 'jpg' | 'png'
}

const MAX_COVER = 10 * 1024 * 1024

/** Fetches a provider's cover. Null when it can't be had or isn't a JPEG or PNG, which every reader shows. */
export async function fetchCoverImage(url: string | undefined): Promise<CoverImage | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null
  try {
    const res = await guardedFetch(url, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok || !res.body || Number(res.headers.get('content-length') ?? 0) > MAX_COVER) return null
    const parts: Uint8Array[] = []
    let size = 0
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.length
      if (size > MAX_COVER) return null
      parts.push(part)
    }
    const data = new Uint8Array(Buffer.concat(parts))
    const ext = sniffImage(data)
    return ext === 'jpg' || ext === 'png' ? { data, ext } : null
  } catch {
    return null
  }
}

/** Adds a cover to an EPUB that has none. Null when it already has one, or has no place for it. */
export function addEpubCover(bytes: Uint8Array, cover: CoverImage): Uint8Array | null {
  if (epubCover(bytes)) return null
  const entries = unzipSync(bytes)
  const container = entries['META-INF/container.xml'] ? Buffer.from(entries['META-INF/container.xml']).toString('utf8') : ''
  const opfPath = /full-path\s*=\s*"([^"]+)"/.exec(container)?.[1]
  if (!opfPath || !entries[opfPath]) return null
  let opf = Buffer.from(entries[opfPath]).toString('utf8')
  const manifest = /<((?:\w+:)?)manifest\b[^>]*?(\/?)>/i.exec(opf)
  if (!manifest || manifest[2] || !/<(?:\w+:)?metadata\b[^>]*(?<!\/)>/i.test(opf)) return null
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''
  const href = `bnx-cover.${cover.ext}`
  if (entries[dir + href]) return null
  const epub3 = /<(?:\w+:)?package\b[^>]*\bversion\s*=\s*["']3/i.test(opf)
  const item = `\n    <${manifest[1]}item id="bnx-cover" href="${href}" media-type="image/${cover.ext === 'jpg' ? 'jpeg' : 'png'}"${epub3 ? ' properties="cover-image"' : ''}/>`
  const at = manifest.index + manifest[0].length
  opf = opf.slice(0, at) + item + opf.slice(at)
  // The older way of naming the cover; many readers, Kindle's converter among them, still look for it.
  opf = opf.replace(/<(?:\w+:)?meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*?(?:\/>|>\s*<\/(?:\w+:)?meta\s*>)/gi, '')
  // First in the metadata, where a later rewrite leaves it, so that rewrite finds nothing to change.
  const metaStart = /<((?:\w+:)?)metadata\b[^>]*>/i.exec(opf)!
  const from = metaStart.index + metaStart[0].length
  opf = `${opf.slice(0, from)}\n    <${metaStart[1]}meta name="cover" content="bnx-cover"/>${opf.slice(from)}`
  entries[opfPath] = Buffer.from(opf, 'utf8')
  entries[dir + href] = new Uint8Array(cover.data)
  return zipEpub(entries)
}

/** Audio files that can carry a picture ffmpeg knows how to write. */
const COVER_AUDIO = new Set(['mp3', 'm4b', 'm4a', 'mp4', 'flac'])

/** True when an audio file has a picture, or when that can't be told. */
async function hasPicture(file: string): Promise<boolean> {
  const ffprobe = tool('ffprobe')
  if (!ffprobe) return true
  return new Promise((resolve) => {
    const child = spawn(ffprobe, ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.on('error', () => resolve(true))
    child.on('close', (code) => resolve(code !== 0 || !!out.trim()))
  })
}

/* ------------------------------------------------------------------ EPUB */

/** Elements in the OPF metadata this app owns; everything else (ids, rights, rendition) is kept. */
const OWNED_DC = ['title', 'creator', 'description', 'publisher', 'date', 'language', 'subject']

/**
 * Rewrites the <metadata> of an OPF package document with the book's details. Keeps the unique
 * identifier and anything this app doesn't manage. Works for EPUB 2 and 3.
 */
export function rewriteOpf(opf: string, m: BookMeta): string {
  const open = /<(?:opf:)?metadata\b[^>]*>/i.exec(opf)
  const close = /<\/(?:opf:)?metadata\s*>/i.exec(opf)
  if (!open || !close || close.index < open.index) throw new Error('The EPUB has no metadata section')
  const epub3 = /<(?:opf:)?package\b[^>]*\bversion\s*=\s*["']3/i.test(opf)
  let body = opf.slice(open.index + open[0].length, close.index)
  const dc = /dc:/.test(body) ? 'dc:' : ''

  // Ids of owned elements, so EPUB 3 <meta refines="#id"> about them can go too.
  const dropped = new Set<string>()
  const ownedRe = new RegExp(`<${dc}(${OWNED_DC.join('|')})\\b([^>]*?)(?:/>|>[\\s\\S]*?</${dc}\\1\\s*>)`, 'gi')
  body = body.replace(ownedRe, (_all, _name, attrs: string) => {
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    if (id) dropped.add(id)
    return ''
  })
  // Series metadata (calibre and EPUB 3 collections) is rewritten too.
  body = body.replace(/<meta\b[^>]*\bname\s*=\s*["']calibre:(series|series_index)["'][^>]*\/?>(\s*<\/meta>)?/gi, '')
  body = body.replace(/<meta\b[^>]*\bproperty\s*=\s*["']belongs-to-collection["'][^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>[\s\S]*?<\/meta>/gi, (_a, id: string) => {
    dropped.add(id)
    return ''
  })
  body = body.replace(/<meta\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*\bproperty\s*=\s*["']belongs-to-collection["'][^>]*>[\s\S]*?<\/meta>/gi, (_a, id: string) => {
    dropped.add(id)
    return ''
  })
  body = body.replace(/<meta\b[^>]*\brefines\s*=\s*["']#([^"']+)["'][^>]*>[\s\S]*?<\/meta>/gi, (all, id: string) => (dropped.has(id) ? '' : all))
  // The ISBN this app added last time is rewritten too; one the book came with is kept.
  body = body.replace(new RegExp(`<${dc}identifier\\b[^>]*\\bid\\s*=\\s*["']bnx-isbn["'][^>]*>[\\s\\S]*?</${dc}identifier\\s*>`, 'gi'), '')
  const kept = body
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  const lines: string[] = []
  const add = (s: string) => lines.push(`    ${s}`)
  add(`<${dc}title${epub3 ? ' id="title"' : ''}>${esc(m.title)}</${dc}title>`)
  if (m.subtitle && epub3) {
    add(`<${dc}title id="subtitle">${esc(m.subtitle)}</${dc}title>`)
    add(`<meta refines="#subtitle" property="title-type">subtitle</meta>`)
  }
  m.authors.forEach((a, i) => {
    if (epub3) {
      add(`<${dc}creator id="creator${i + 1}">${esc(a)}</${dc}creator>`)
      add(`<meta refines="#creator${i + 1}" property="role" scheme="marc:relators">aut</meta>`)
    } else add(`<${dc}creator opf:role="aut">${esc(a)}</${dc}creator>`)
  })
  if (m.description) add(`<${dc}description>${esc(m.description)}</${dc}description>`)
  if (m.publisher) add(`<${dc}publisher>${esc(m.publisher)}</${dc}publisher>`)
  if (m.publishedDate) add(`<${dc}date>${esc(m.publishedDate)}</${dc}date>`)
  // EPUB requires a language; keep "und" rather than none.
  add(`<${dc}language>${esc(m.language || 'und')}</${dc}language>`)
  for (const s of [...new Set([...m.subjects, ...m.genres])]) add(`<${dc}subject>${esc(s)}</${dc}subject>`)
  if (m.isbn && !kept.join('').replace(/-/g, '').includes(m.isbn.replace(/-/g, ''))) add(`<${dc}identifier id="bnx-isbn"${epub3 ? '' : ' opf:scheme="ISBN"'}>${epub3 ? 'urn:isbn:' : ''}${esc(m.isbn)}</${dc}identifier>`)
  if (m.series?.name) {
    add(`<meta name="calibre:series" content="${esc(m.series.name)}"/>`)
    if (m.series.position) add(`<meta name="calibre:series_index" content="${esc(m.series.position)}"/>`)
    if (epub3) {
      add(`<meta property="belongs-to-collection" id="series">${esc(m.series.name)}</meta>`)
      add(`<meta refines="#series" property="collection-type">series</meta>`)
      if (m.series.position) add(`<meta refines="#series" property="group-position">${esc(m.series.position)}</meta>`)
    }
  }
  const nsFix = dc && !/xmlns:dc\s*=/.test(open[0]) && !/xmlns:dc\s*=/.test(opf.slice(0, open.index)) ? open[0].replace(/>$/, ' xmlns:dc="http://purl.org/dc/elements/1.1/">') : open[0]
  return opf.slice(0, open.index) + nsFix + '\n' + [...kept.map((l) => `    ${l}`), ...lines].join('\n') + '\n  ' + opf.slice(close.index)
}

/** Zips an EPUB back with the mimetype entry first and stored, as readers expect. */
/** Packs an EPUB, with the mimetype first and unpacked, as the format asks. */
export function zipEpub(entries: Record<string, Uint8Array>): Uint8Array {
  const out: Zippable = {}
  if (entries.mimetype) out.mimetype = [entries.mimetype, { level: 0 }]
  for (const [name, bytes] of Object.entries(entries)) if (name !== 'mimetype') out[name] = bytes
  return zipSync(out, { level: 6 })
}

export function writeEpub(bytes: Uint8Array, m: BookMeta): Uint8Array | null {
  const entries = unzipSync(bytes)
  const container = entries['META-INF/container.xml'] ? Buffer.from(entries['META-INF/container.xml']).toString('utf8') : ''
  const opfPath = /full-path\s*=\s*"([^"]+)"/.exec(container)?.[1] ?? Object.keys(entries).find((n) => n.endsWith('.opf'))
  if (!opfPath || !entries[opfPath]) throw new Error('The EPUB has no package document')
  const before = Buffer.from(entries[opfPath]).toString('utf8')
  const after = rewriteOpf(before, m)
  if (after === before) return null
  entries[opfPath] = Buffer.from(after, 'utf8')
  return zipEpub(entries)
}

/* ------------------------------------------------------------------ CBZ */

/** For offload(): an EPUB file with the book's details written in (null when nothing changes), and whether it has a cover. */
export function rewriteEpubFile(file: string, m: BookMeta): { out: Uint8Array | null; hasCover: boolean } {
  const before = new Uint8Array(readFileSync(file))
  const out = writeEpub(before, m)
  return { out, hasCover: !!epubCover(out ?? before) }
}

/** For offload(): adds a cover to the rewritten bytes, or to the file as it is. */
export function addCoverToEpub(file: string, rewritten: Uint8Array | null, cover: CoverImage): Uint8Array | null {
  return addEpubCover(rewritten ?? new Uint8Array(readFileSync(file)), cover)
}

/** For offload(): a CBZ file with the book's details written in, or null when nothing changes. */
export function rewriteCbzFile(file: string, m: BookMeta): Uint8Array | null {
  return writeCbz(new Uint8Array(readFileSync(file)), m)
}

export function comicInfoFor(m: BookMeta, existing: ComicInfo | null): ComicInfo {
  const by = (roles: string[]) => [...new Set(m.credits.filter((c) => roles.includes(c.role)).map((c) => c.name))].join(', ') || undefined
  const date = m.publishedDate?.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/)
  return {
    ...(existing ?? {}),
    Title: m.title,
    Series: m.series?.name ?? existing?.Series,
    Number: m.issueNumber ?? m.series?.position ?? existing?.Number,
    Volume: m.volume && /^\d+$/.test(m.volume) ? Number(m.volume) : existing?.Volume,
    Summary: m.description ?? existing?.Summary,
    Year: date ? Number(date[1]) : existing?.Year,
    Month: date?.[2] ? Number(date[2]) : existing?.Month,
    Day: date?.[3] ? Number(date[3]) : existing?.Day,
    Writer: by(['writer', 'author']) ?? (m.authors.length ? m.authors.join(', ') : existing?.Writer),
    Penciller: by(['artist', 'illustrator']) ?? existing?.Penciller,
    Colorist: by(['colorist']) ?? existing?.Colorist,
    Letterer: by(['letterer']) ?? existing?.Letterer,
    Editor: by(['editor']) ?? existing?.Editor,
    Translator: by(['translator']) ?? existing?.Translator,
    Publisher: m.publisher ?? existing?.Publisher,
    Genre: m.genres.length ? m.genres.join(', ') : existing?.Genre,
    Tags: m.subjects.length ? m.subjects.filter((s) => !m.genres.includes(s)).join(', ') || existing?.Tags : existing?.Tags,
    LanguageISO: m.language ?? existing?.LanguageISO,
    Manga: m.rightToLeft ? 'YesAndRightToLeft' : existing?.Manga
  }
}

export function writeCbz(bytes: Uint8Array, m: BookMeta): Uint8Array | null {
  const entries = unzipSync(bytes)
  const name = Object.keys(entries).find((n) => /(^|\/)comicinfo\.xml$/i.test(n))
  const existing = name ? parseComicInfo(Buffer.from(entries[name]).toString('utf8')) : null
  const xml = buildComicInfo(comicInfoFor(m, existing))
  if (name && Buffer.from(entries[name]).toString('utf8') === xml) return null
  if (name && name !== 'ComicInfo.xml') delete entries[name]
  const out: Zippable = {}
  // Images are already compressed; storing them keeps the rewrite quick.
  for (const [n, b] of Object.entries(entries)) out[n] = [b, { level: /\.(jpe?g|png|webp|gif|avif|jxl)$/i.test(n) ? 0 : 6 }]
  out['ComicInfo.xml'] = [Buffer.from(xml, 'utf8'), { level: 6 }]
  return zipSync(out)
}

/* ------------------------------------------------------------------ audio */

function run(cmd: string, args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stderr }))
  })
}

/** Tags ffmpeg writes for a book; the same names work for MP3 (ID3), MP4/M4B, Ogg and FLAC. */
export function audioTags(m: BookMeta, track?: { index: number; count: number }): Record<string, string> {
  const t: Record<string, string> = {
    album: m.title,
    artist: m.authors.join(', '),
    album_artist: m.authors.join(', '),
    genre: 'Audiobook'
  }
  if (!track || track.count === 1) t.title = m.title
  if (track && track.count > 1) t.track = `${track.index}/${track.count}`
  if (m.narrators.length) t.composer = m.narrators.join(', ')
  if (m.publishedDate) t.date = m.publishedDate.slice(0, 4)
  if (m.publisher) t.publisher = m.publisher
  if (m.description) t.description = m.description.slice(0, 4000)
  if (m.subtitle) t.subtitle = m.subtitle
  if (m.series?.name) {
    t.series = m.series.name
    if (m.series.position) t['series-part'] = m.series.position
    t.grouping = `${m.series.name}${m.series.position ? ` #${m.series.position}` : ''}`
  }
  if (m.isbn) t.isbn = m.isbn
  if (m.asin) t.asin = m.asin
  if (m.language) t.language = m.language
  return t
}

/** What ffprobe lists with the tags but belongs to the container. */
const NOT_TAGS = new Set(['major_brand', 'minor_version', 'compatible_brands', 'encoder', 'creation_time'])

/** Tags the file had or should get that ffmpeg has no MP4 atom for, under the names they had. */
async function tagsLeftOut(before: string, after: string, tags: Record<string, string>): Promise<Record<string, string>> {
  const was = await probe(before)
  const now = await probe(after)
  if (!was || !now) throw new Error('ffprobe is not installed')
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries({ ...was.tags, ...tags })) {
    if (!v || NOT_TAGS.has(k) || now.tags[k] !== undefined) continue
    // Names in capitals are what other audiobook tools write for the ones added here.
    out[was.names?.find((n) => n.toLowerCase() === k) ?? k.toUpperCase()] = v
  }
  return out
}

/** Rewrites the tags of an audio file without re-encoding. The streams, cover and chapters stay; `cover` is added when given. */
export async function writeAudio(file: string, tags: Record<string, string>, cover?: CoverImage): Promise<void> {
  const ffmpeg = tool('ffmpeg')
  if (!ffmpeg) throw new Error('ffmpeg is not installed')
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.bnx-tags${path.extname(file)}`)
  const done = `${tmp}.mp4`
  const picture = cover ? path.join(path.dirname(file), `.${path.basename(file)}.bnx-cover.${cover.ext}`) : null
  const e = ext(file)
  const mp4 = ['m4b', 'm4a', 'mp4'].includes(e)
  const args = ['-v', 'error', '-nostdin', '-y', '-i', file]
  if (picture) args.push('-i', picture)
  // The data streams of an MP4 are its chapter titles, which -map_chapters writes again.
  args.push('-map', '0', ...(mp4 ? ['-map', '-0:d'] : []), ...(picture ? ['-map', '1:v', '-disposition:v:0', 'attached_pic'] : []), '-c', 'copy', '-map_metadata', '0', '-map_chapters', '0')
  for (const [k, v] of Object.entries(tags)) args.push('-metadata', `${k}=${v}`)
  if (e === 'mp3') args.push('-id3v2_version', '3', '-write_id3v1', '1')
  if (mp4) args.push('-f', 'mp4')
  args.push(tmp)
  try {
    if (picture) writeFileSync(picture, cover!.data)
    const out = await run(ffmpeg, args)
    if (out.code !== 0 || !existsSync(tmp) || statSync(tmp).size === 0) throw new Error(out.stderr.trim().split('\n')[0] || 'ffmpeg failed')
    if (mp4) {
      await copyMp4WithTags(tmp, done, await tagsLeftOut(file, tmp, tags))
      renameSync(done, file)
    } else renameSync(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
    rmSync(done, { force: true })
    if (picture) rmSync(picture, { force: true })
  }
}

/* ------------------------------------------------------------------ files */

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer)
  return h.digest('hex')
}

/** Writes bytes next to the file and swaps them in, so a crash never leaves half a book. */
function replaceFile(file: string, bytes: Uint8Array) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.bnx-tmp`)
  try {
    writeFileSync(tmp, bytes)
    renameSync(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
  }
}

async function afterWrite(f: File) {
  const p = f.get('path') as string
  const st = statSync(p)
  f.set({ size: st.size, mtime: st.mtime })
  if (f.get('contentHash')) f.set('contentHash', await sha256(p))
  await f.save()
}

/**
 * Writes a book's details into its own files: the OPF inside EPUBs, ComicInfo.xml inside CBZs and
 * the tags of audio files. A book without a cover gets the provider's; one it came with is never
 * replaced. Other formats (PDF, CBR, MOBI) are left alone and reported as skipped.
 */
export async function writeWorkFiles(workId: string, providerOrder: string[]): Promise<FileWriteResult[]> {
  const meta = await effectiveBook(workId, providerOrder)
  const work = await loadWork(workId)
  const results: FileWriteResult[] = []
  // Fetched once, and only when a file turns out to need it.
  let fetched: Promise<CoverImage | null> | undefined
  const cover = () => (fetched ??= fetchCoverImage(meta.coverUrl))
  for (const edition of (work.get('editions') as Edition[]) ?? []) {
    const holdings = ((edition.get('holdings') as Holding[]) ?? []).filter((h) => h.get('kind') === 'local')
    for (const h of holdings) {
      const files = await File.findAll({ where: { holdingId: h.get('id') }, order: [['trackIndex', 'ASC'], ['path', 'ASC']] })
      const audio = files.filter((f) => AUDIO.has(ext(f.get('path') as string)))
      for (const f of files) {
        const p = f.get('path') as string
        const r: FileWriteResult = { fileId: f.get('id') as string, name: path.basename(p), outcome: 'skipped' }
        results.push(r)
        try {
          if (!existsSync(p)) {
            r.outcome = 'failed'
            r.reason = 'The file is missing'
            continue
          }
          const e = ext(p)
          if (e === 'epub' || e === 'kepub') {
            // Unpacking and repacking a whole book is done on the helper thread.
            const first = await offload<{ out: Uint8Array | null; hasCover: boolean }>('library/write-files', 'rewriteEpubFile', [p, meta])
            let out = first.out
            const image = meta.coverUrl && !first.hasCover ? await cover() : null
            if (image) out = (await offload<Uint8Array | null>('library/write-files', 'addCoverToEpub', [p, out, image])) ?? out
            if (!out) r.outcome = 'unchanged'
            else {
              replaceFile(p, out)
              await afterWrite(f)
              r.outcome = 'written'
            }
          } else if (e === 'cbz') {
            const out = await offload<Uint8Array | null>('library/write-files', 'rewriteCbzFile', [p, meta])
            if (!out) r.outcome = 'unchanged'
            else {
              replaceFile(p, out)
              await afterWrite(f)
              r.outcome = 'written'
            }
          } else if (AUDIO.has(e)) {
            const index = audio.indexOf(f) + 1
            const tags = audioTags(meta, { index, count: audio.length })
            const now = (await probe(p))?.tags ?? {}
            const image = meta.coverUrl && COVER_AUDIO.has(e) && !(await hasPicture(p)) ? await cover() : null
            // Containers rename some tags (MP4 keeps "date" as a year); compare what can be compared.
            if (!image && Object.entries(tags).every(([k, v]) => (now[k] ?? '') === v || (k === 'date' && !!now[k]?.startsWith(v)))) {
              r.outcome = 'unchanged'
              continue
            }
            await writeAudio(p, tags, image ?? undefined)
            await afterWrite(f)
            r.outcome = 'written'
          } else r.reason = `${e.toUpperCase() || 'This format'} files can't hold these details`
        } catch (err) {
          r.outcome = 'failed'
          r.reason = err instanceof Error ? err.message : String(err)
        }
      }
    }
  }
  return results
}
