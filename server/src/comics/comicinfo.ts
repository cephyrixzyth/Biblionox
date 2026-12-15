import { readFileSync } from 'node:fs'
import { XMLParser } from 'fast-xml-parser'
import { unzipSync } from 'fflate'

/** The ComicInfo.xml fields this app reads and writes (schema 2.0, with 2.1 additions). */
export interface ComicInfo {
  Title?: string
  Series?: string
  Number?: string
  Count?: number
  Volume?: number
  Summary?: string
  Notes?: string
  Year?: number
  Month?: number
  Day?: number
  Writer?: string
  Penciller?: string
  Inker?: string
  Colorist?: string
  Letterer?: string
  CoverArtist?: string
  Editor?: string
  Translator?: string
  Publisher?: string
  Genre?: string
  Tags?: string
  Web?: string
  PageCount?: number
  LanguageISO?: string
  Format?: string
  /** "Yes", "No" or "YesAndRightToLeft". */
  Manga?: 'Yes' | 'No' | 'YesAndRightToLeft' | 'Unknown'
  StoryArc?: string
  StoryArcNumber?: string
  SeriesGroup?: string
  ScanInformation?: string
  /** One entry per page; only the image index and type are written. */
  Pages?: { Image: number; Type?: 'FrontCover' | 'Story' | 'Other' }[]
}

/** The schema fixes the order, and strict readers refuse a file that breaks it. */
const ORDER: (keyof ComicInfo)[] = [
  'Title',
  'Series',
  'Number',
  'Count',
  'Volume',
  'Summary',
  'Notes',
  'Year',
  'Month',
  'Day',
  'Writer',
  'Penciller',
  'Inker',
  'Colorist',
  'Letterer',
  'CoverArtist',
  'Editor',
  'Translator',
  'Publisher',
  'Genre',
  'Tags',
  'Web',
  'PageCount',
  'LanguageISO',
  'Format',
  'Manga',
  'ScanInformation',
  'StoryArc',
  'StoryArcNumber',
  'SeriesGroup'
]

const escapeXml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Characters XML 1.0 can't hold.
    .replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, '')

/** Writes ComicInfo.xml. Empty fields are left out. */
export function buildComicInfo(info: ComicInfo): string {
  const lines = ['<?xml version="1.0" encoding="utf-8"?>', '<ComicInfo xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">']
  for (const key of ORDER) {
    const v = info[key]
    if (v === undefined || v === null || v === '') continue
    lines.push(`  <${key}>${escapeXml(String(v))}</${key}>`)
  }
  if (info.Pages?.length) {
    lines.push('  <Pages>')
    for (const p of info.Pages) lines.push(`    <Page Image="${p.Image}"${p.Type ? ` Type="${p.Type}"` : ''} />`)
    lines.push('  </Pages>')
  }
  lines.push('</ComicInfo>', '')
  return lines.join('\n')
}

const NUMERIC = new Set<keyof ComicInfo>(['Count', 'Volume', 'Year', 'Month', 'Day', 'PageCount'])

/** Reads ComicInfo.xml text. Unknown fields are ignored; a broken file gives null. */
export function parseComicInfo(xml: string): ComicInfo | null {
  let doc: { ComicInfo?: Record<string, unknown> }
  try {
    doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, trimValues: true, processEntities: true }).parse(xml)
  } catch {
    return null
  }
  const root = doc?.ComicInfo
  if (!root || typeof root !== 'object') return null
  const out: ComicInfo = {}
  for (const key of ORDER) {
    const raw = root[key]
    if (raw === undefined || raw === null || typeof raw === 'object') continue
    const text = String(raw).trim()
    if (!text) continue
    if (NUMERIC.has(key)) {
      const n = Number(text)
      if (Number.isFinite(n)) (out as Record<string, unknown>)[key] = n
    } else (out as Record<string, unknown>)[key] = text
  }
  const pages = (root.Pages as { Page?: unknown } | undefined)?.Page
  if (pages) {
    out.Pages = (Array.isArray(pages) ? pages : [pages])
      .map((p) => p as { Image?: string; Type?: string })
      .filter((p) => p.Image !== undefined)
      .map((p) => ({ Image: Number(p.Image), ...(p.Type ? { Type: p.Type as 'Story' } : {}) }))
  }
  return out
}

/** The ComicInfo.xml inside a CBZ, or null when there is none or the file can't be read. */
export function comicInfoFromCbz(file: string): ComicInfo | null {
  try {
    const zip = unzipSync(readFileSync(file), { filter: (f) => /(^|\/)comicinfo\.xml$/i.test(f.name) })
    const entry = Object.values(zip)[0]
    return entry ? parseComicInfo(Buffer.from(entry).toString('utf8')) : null
  } catch {
    return null
  }
}
