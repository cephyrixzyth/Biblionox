import type { SyncMap } from '@biblionox/sdk'
import { strFromU8, strToU8, unzipSync, Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path/posix'
import type { Writable } from 'node:stream'
import type { ReadAlongPayload } from './store.js'

const AUDIO_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  m4b: 'audio/mp4',
  mp4: 'audio/mp4'
}

const ACTIVE_CLASS = '-epub-media-overlay-active'
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

/** SMIL clock value, for example 01:02:03.250 */
export function clock(sec: number): string {
  const ms = Math.round(sec * 1000)
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = (ms % 60_000) / 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag)
  return m ? (m[2] ?? m[3]) : null
}

function decode(p: string) {
  try {
    return decodeURIComponent(p)
  } catch {
    return p
  }
}

export interface ExportAudio {
  path: string
  /** Name inside the EPUB, without folder. */
  name: string
}

export interface OverlayPlan {
  /** Text entries of the EPUB after changes, by path. */
  text: Map<string, string>
  /** Entries copied unchanged from the original EPUB. */
  copy: Map<string, Uint8Array>
  audio: { entry: string; path: string }[]
}

/**
 * Plans an EPUB 3 with media overlays: the original book with sentence elements added to its
 * chapters, one SMIL document per chapter, and the library's audio files stored inside.
 */
export function planOverlayEpub(original: Uint8Array, payload: ReadAlongPayload, audio: ExportAudio[]): OverlayPlan {
  if (audio.some((a) => !Object.hasOwn(AUDIO_TYPES, a.name.split('.').pop()!.toLowerCase()))) {
    throw new Error('EPUB read-along export requires MP3 or MP4 audio (including M4A and M4B). Convert other tracks and align the converted files.')
  }
  const files = unzipSync(original)
  const map: SyncMap = payload.map
  const text = new Map<string, string>()
  for (const [name, content] of Object.entries(payload.markup)) text.set(name, content)

  const containerXml = text.get('META-INF/container.xml') ?? (files['META-INF/container.xml'] ? strFromU8(files['META-INF/container.xml']) : '')
  const opfPath = /full-path\s*=\s*"([^"]+)"/.exec(containerXml)?.[1]
  if (!opfPath) throw new Error('The EPUB has no package document')
  let opf = text.get(opfPath) ?? (files[opfPath] ? strFromU8(files[opfPath]) : null)
  if (!opf) throw new Error('The EPUB has no package document')
  const opfDir = path.dirname(opfPath) === '.' ? '' : path.dirname(opfPath)
  const inOpf = (p: string) => (opfDir ? `${opfDir}/${p}` : p)
  const rel = (from: string, to: string) => path.relative(path.dirname(from) === '.' ? '' : path.dirname(from), to)
    .split('/').map(encodeURIComponent).join('/')

  // One overlay per chapter that has sentences, named after the chapter.
  const byHref = new Map<string, SyncMap['sentences']>()
  for (const s of map.sentences) {
    const list = byHref.get(s.href)
    if (list) list.push(s)
    else byHref.set(s.href, [s])
  }
  const audioEntry = audio.map((a) => inOpf(`Audio/${a.name}`))
  const overlays: { id: string; href: string; smilPath: string; duration: number }[] = []
  let n = 0
  for (const [href, sentences] of byHref) {
    const doc = text.get(href) ?? (files[href] ? strFromU8(files[href]) : null)
    const anchors = new Set(Array.from(doc?.matchAll(/\sid\s*=\s*(?:"([^"]+)"|'([^']+)')/g) ?? [], (match) => match[1] ?? match[2]))
    if (!doc || sentences.some((sentence) => !anchors.has(sentence.id) || !audioEntry[sentence.track])) {
      throw new Error('The read-along is missing sentence anchors or audio tracks. Run alignment again before exporting.')
    }
    n++
    const id = `bnx-overlay-${n}`
    const smilPath = inOpf(`MediaOverlays/${path.basename(href).replace(/\.[^.]+$/, '')}-${n}.smil`)
    const pars = sentences
      .map(
        (s, i) =>
          `<par id="p${i + 1}"><text src="${esc(rel(smilPath, href))}#${encodeURIComponent(s.id)}"/><audio src="${esc(rel(smilPath, audioEntry[s.track]))}" clipBegin="${clock(s.start)}" clipEnd="${clock(s.end)}"/></par>`
      )
      .join('')
    text.set(
      smilPath,
      `<?xml version="1.0" encoding="UTF-8"?><smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0"><body><seq id="seq-${n}" epub:textref="${esc(rel(smilPath, href))}" epub:type="chapter">${pars}</seq></body></smil>`
    )
    overlays.push({ id, href, smilPath, duration: sentences.reduce((t, s) => t + Math.max(0, s.end - s.start), 0) })

    // A style for the sentence being read, for reading apps that don't bring their own.
    if (!doc.includes('read-along.css')) text.set(href, doc.replace(/<\/head>/i, `<link rel="stylesheet" type="text/css" href="${esc(rel(href, inOpf('Styles/read-along.css')))}"/></head>`))
  }
  text.set(inOpf('Styles/read-along.css'), `.${ACTIVE_CLASS} { background-color: rgba(245, 197, 66, 0.45); border-radius: 0.15em; }\n`)

  // Package document: link each chapter to its overlay, list the new files, add durations.
  const hrefToOverlay = new Map(overlays.map((o) => [o.href, o.id]))
  opf = opf.replace(/<item\b[^>]*>/g, (tag) => {
    const href = attr(tag, 'href')
    const overlay = href ? hrefToOverlay.get(path.normalize(inOpf(decode(href)))) : undefined
    if (!overlay || attr(tag, 'media-overlay')) return tag
    return tag.replace(/\s*(\/?)>$/, ` media-overlay="${overlay}"$1>`)
  })
  const items = [
    ...overlays.map((o) => `<item id="${o.id}" href="${esc(rel(opfPath, o.smilPath))}" media-type="application/smil+xml"/>`),
    ...audio.map((a, i) => `<item id="bnx-audio-${i + 1}" href="${esc(rel(opfPath, audioEntry[i]))}" media-type="${AUDIO_TYPES[a.name.split('.').pop()!.toLowerCase()]}"/>`),
    `<item id="bnx-read-along-css" href="${esc(rel(opfPath, inOpf('Styles/read-along.css')))}" media-type="text/css"/>`
  ]
  opf = opf.replace(/<\/(\w+:)?manifest>/, (m) => `${items.join('')}${m}`)
  const total = overlays.reduce((t, o) => t + o.duration, 0)
  const metas = [
    ...overlays.map((o) => `<meta property="media:duration" refines="#${o.id}">${clock(o.duration)}</meta>`),
    `<meta property="media:duration">${clock(total)}</meta>`,
    `<meta property="media:active-class">${ACTIVE_CLASS}</meta>`
  ]
  opf = opf.replace(/<meta\s+property="media:[^"]*"[^>]*>[^<]*<\/meta>/g, '')
  opf = opf.replace(/<\/(\w+:)?metadata>/, (m) => `${metas.join('')}${m}`)
  // Media overlays are an EPUB 3 feature.
  opf = opf.replace(/(<(\w+:)?package\b[^>]*\sversion=")2\.0(")/, '$13.0$3')
  text.set(opfPath, opf)

  const copy = new Map<string, Uint8Array>()
  for (const [name, bytes] of Object.entries(files)) if (!text.has(name) && name !== 'mimetype' && !name.endsWith('/')) copy.set(name, bytes)
  return { text, copy, audio: audio.map((a, i) => ({ entry: audioEntry[i], path: a.path })) }
}

/**
 * Writes the planned EPUB to `out` as it is zipped. Audio is stored without compression and
 * streamed from disk, so a long audiobook never has to fit in memory.
 */
export async function writeOverlayEpub(plan: OverlayPlan, out: Writable): Promise<void> {
  let failed: Error | null = null
  let waiting: Promise<void> | null = null
  const zip = new Zip((err, chunk, final) => {
    if (err) failed = err
    else if (chunk.length && !out.destroyed && !out.write(chunk) && !waiting) {
      waiting = new Promise((r) => {
        const go = () => {
          out.off('drain', go)
          out.off('close', go)
          waiting = null
          r()
        }
        out.once('drain', go)
        // The reader went away: stop waiting for room that will never come.
        out.once('close', go)
      })
    }
    if (final && !out.destroyed) out.end()
  })
  const gone = () => {
    if (out.destroyed) failed ??= new Error('The download was stopped')
  }
  const add = async (entry: ZipPassThrough | ZipDeflate, data: Uint8Array) => {
    zip.add(entry)
    entry.push(data, true)
    if (waiting) await waiting
    gone()
  }
  await add(new ZipPassThrough('mimetype'), strToU8('application/epub+zip'))
  const meta = [...plan.copy.keys(), ...plan.text.keys()].filter((n) => n.startsWith('META-INF/'))
  for (const name of [...meta, ...[...plan.copy.keys(), ...plan.text.keys()].filter((n) => !n.startsWith('META-INF/'))]) {
    const data = plan.text.has(name) ? strToU8(plan.text.get(name)!) : plan.copy.get(name)!
    await add(/\.(jpe?g|png|gif|webp|woff2?|mp3|m4a)$/i.test(name) ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 }), data)
    if (failed) throw failed
  }
  for (const a of plan.audio) {
    const entry = new ZipPassThrough(a.entry)
    zip.add(entry)
    for await (const chunk of createReadStream(a.path)) {
      entry.push(chunk as Uint8Array)
      if (waiting) await waiting
      gone()
      if (failed) throw failed
    }
    entry.push(new Uint8Array(0), true)
  }
  zip.end()
  if (waiting) await waiting
}

export async function readEpub(p: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(p))
}
