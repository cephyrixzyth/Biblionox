import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PageImage } from '@biblionox/sdk'
import { Op, type Sequelize } from 'sequelize'
import { freeName } from '../acquisition/import.js'
import { safeSegment } from '../housekeeping/template.js'
import { addWork } from '../library/catalog.js'
import { offload } from '../jobs/offload.js'
import { pathHash } from '../library/paths.js'
import {
  ComicChapter,
  ComicFollow,
  Edition,
  File,
  Holding,
  Library,
  LIBRARY_FORMATS,
  Series,
  SourceConnection,
  Work,
  WorkSeries,
  type ContributorRole,
  type FollowInfo,
  type LibraryType
} from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { buildComicInfo, type ComicInfo } from './comicinfo.js'
import { applyGroups } from './follow.js'
import { chapterLabel, paddedNumber } from './numbers.js'
import { callSource } from './sources.js'

export const workRoot = () => path.join(process.env.CACHE_DIR ?? path.join(os.tmpdir(), 'biblionox-cache'), 'comic-download')
export const workDirFor = (chapterId: string) => path.join(workRoot(), chapterId)

/** Largest page image accepted, in bytes. */
const MAX_PAGE_BYTES = 50 * 1024 * 1024
const PAGE_TIMEOUT_MS = 60_000

const IMAGE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/jxl': 'jxl'
}

/** Recognises an image by its first bytes, for servers that send no useful content type. */
export function sniffImage(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif'
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp'
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70 && b[8] === 0x61 && b[9] === 0x76) return 'avif'
  if ((b[0] === 0xff && b[1] === 0x0a) || (b[4] === 0x4a && b[5] === 0x58 && b[6] === 0x4c)) return 'jxl'
  return null
}

/** How long to wait before each further try of a page. */
export const PAGE_RETRY_WAITS_MS = [1000, 2000]

/**
 * Gets one page image; tries again on a network error or a server error. An extension host
 * also answers "not found" for a moment while it is still preparing a page, so that is tried again too.
 */
export async function fetchPage(page: PageImage, signal?: AbortSignal, waits: number[] = PAGE_RETRY_WAITS_MS): Promise<{ data: Uint8Array; ext: string }> {
  if ('dataBase64' in page) {
    const data = Buffer.from(page.dataBase64, 'base64')
    const ext = IMAGE_EXT[page.mime?.toLowerCase()] ?? sniffImage(data)
    if (!ext) throw new Error('A page is not an image')
    return { data, ext }
  }
  if (!/^https?:\/\//i.test(page.url)) throw new Error('A page address is not a web address')
  let lastError: Error | null = null
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, waits[attempt - 1]))
    try {
      const res = await fetch(page.url, { headers: page.headers ?? {}, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]) : AbortSignal.timeout(PAGE_TIMEOUT_MS), redirect: 'follow' })
      if (res.status >= 500 || res.status === 429 || res.status === 404) throw new Error(`The page server answered ${res.status}`)
      if (!res.ok) throw Object.assign(new Error(`The page server answered ${res.status}`), { final: true })
      const length = Number(res.headers.get('content-length'))
      if (length > MAX_PAGE_BYTES) throw Object.assign(new Error('A page image is larger than 50 MB'), { final: true })
      const data = new Uint8Array(await res.arrayBuffer())
      if (data.byteLength > MAX_PAGE_BYTES) throw Object.assign(new Error('A page image is larger than 50 MB'), { final: true })
      const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      const ext = sniffImage(data) ?? IMAGE_EXT[type]
      if (!ext) throw Object.assign(new Error('A page is not an image'), { final: true })
      return { data, ext }
    } catch (err) {
      if (signal?.aborted) throw err
      lastError = err as Error
      if ((err as { final?: boolean }).final) break
    }
  }
  throw lastError ?? new Error('A page could not be downloaded')
}

export interface ChapterJobState extends Record<string, unknown> {
  pages?: string[]
}

async function load(chapterId: string) {
  const chapter = await ComicChapter.findByPk(chapterId)
  if (!chapter) throw new Error('The chapter was removed')
  const follow = await ComicFollow.findByPk(chapter.get('followId') as string)
  if (!follow) throw new Error('The followed series was removed')
  const connection = await SourceConnection.findByPk(follow.get('connectionId') as string)
  if (!connection) throw new Error('The source of this series was removed')
  return { chapter, follow, connection }
}

/** Stage 1: asks the source for the page list and downloads every page into the work folder. */
// One chapter at a time from each source. An extension host fails pages ("not found", from an
// error inside it) when two chapters of a series are fetched at once, and a source's own site
// is kinder to one reader than to several.
const perSource = new Map<string, Promise<unknown>>()

export async function stagePages(host: PluginHost, chapterId: string, state: ChapterJobState, signal: AbortSignal) {
  const { connection } = await load(chapterId)
  const key = connection.get('id') as string
  const run = (perSource.get(key) ?? Promise.resolve()).then(() => pagesOf(host, chapterId, state, signal))
  const tail = run.catch(() => undefined)
  perSource.set(key, tail)
  void tail.then(() => {
    if (perSource.get(key) === tail) perSource.delete(key)
  })
  return run
}

async function pagesOf(host: PluginHost, chapterId: string, state: ChapterJobState, signal: AbortSignal) {
  signal.throwIfAborted()
  const { chapter, follow, connection } = await load(chapterId)
  chapter.set({ status: 'downloading', error: null })
  await chapter.save()
  const pages = (await callSource<PageImage[]>(host, connection, 'pages', follow.get('catalogueId'), chapter.get('chapterKey'))) ?? []
  if (!pages.length) throw new Error('The source listed no pages for this chapter')
  const dir = workDirFor(chapterId)
  mkdirSync(dir, { recursive: true })
  const done = new Map(readdirSync(dir).filter((f) => !f.endsWith('.part')).map((f) => [f.split('.')[0], path.join(dir, f)]))
  const files: string[] = []
  for (const [i, page] of pages.entries()) {
    const stem = String(i + 1).padStart(4, '0')
    const have = done.get(stem)
    if (have && statSync(have).size > 0) {
      files.push(have)
      continue
    }
    const { data, ext } = await fetchPage(page, signal)
    const out = path.join(dir, `${stem}.${ext}`)
    // Under another name until it is whole: a page cut short by a restart must not count as downloaded.
    writeFileSync(`${out}.part`, data)
    renameSync(`${out}.part`, out)
    files.push(out)
  }
  state.pages = files
}

/** Libraries a source chapter goes into: the follow's own, else the first manga or comics library with a folder. */
export async function chapterLibrary(libraryId: string | null) {
  if (libraryId) {
    const lib = await Library.findByPk(libraryId)
    if (lib && LIBRARY_FORMATS[lib.get('type') as LibraryType].includes('comic') && ((lib.get('folders') as string[]) ?? []).length) return lib
  }
  const all = await Library.findAll({ order: [['createdAt', 'ASC']] })
  for (const type of ['manga', 'comics']) {
    const lib = all.find((l) => l.get('type') === type && ((l.get('folders') as string[]) ?? []).length)
    if (lib) return lib
  }
  return null
}

/** Story arcs the work belongs to, for ComicInfo. */
async function arcOf(workId: string) {
  const links = await WorkSeries.findAll({ where: { workId } })
  for (const l of links) {
    const s = await Series.findByPk(l.get('seriesId') as string)
    if (s?.get('kind') === 'arc') return { name: s.get('name') as string, position: (l.get('position') as string | null) ?? undefined }
  }
  return null
}

/** The ComicInfo.xml for a downloaded chapter. */
export function chapterComicInfo(input: {
  series: string
  chapter: { name: string; numberText: string | null; volume: string | null; scanlator: string | null; url: string | null; uploadedAt: Date | null }
  info: FollowInfo
  pages: number
  manga: boolean
  arc?: { name: string; position?: string } | null
}): ComicInfo {
  const { chapter, info } = input
  const up = chapter.uploadedAt
  return {
    Title: chapter.name || undefined,
    Series: input.series,
    Number: chapter.numberText ?? undefined,
    Volume: chapter.volume && Number.isFinite(Number(chapter.volume)) ? Number(chapter.volume) : undefined,
    Summary: info.description,
    Notes: 'Downloaded from a source by Biblionox.',
    Year: up ? up.getUTCFullYear() : undefined,
    Month: up ? up.getUTCMonth() + 1 : undefined,
    Day: up ? up.getUTCDate() : undefined,
    Writer: info.authors?.join(', ') || undefined,
    Penciller: info.artists?.join(', ') || undefined,
    Translator: chapter.scanlator ?? undefined,
    ScanInformation: chapter.scanlator ?? undefined,
    Genre: info.genres?.join(', ') || undefined,
    Web: chapter.url ?? info.url,
    PageCount: input.pages,
    LanguageISO: info.lang && info.lang !== 'all' && info.lang !== 'multi' ? info.lang : undefined,
    Manga: input.manga ? 'YesAndRightToLeft' : undefined,
    StoryArc: input.arc?.name,
    StoryArcNumber: input.arc?.position,
    Pages: Array.from({ length: input.pages }, (_, i) => ({ Image: i, ...(i === 0 ? { Type: 'FrontCover' as const } : {}) }))
  }
}

// Filing is quick, and one at a time: two chapters of a series filed at once would race to add the
// same series and contributors, and SQLite allows one write transaction at a time anyway.
let filing: Promise<unknown> = Promise.resolve()

/** Stage 2: packs the pages into a CBZ with ComicInfo.xml and files it into the library. */
export function stageFile(sequelize: Sequelize, chapterId: string, state: ChapterJobState) {
  const run = filing.then(() => fileChapter(sequelize, chapterId, state))
  filing = run.catch(() => undefined)
  return run
}

async function fileChapter(sequelize: Sequelize, chapterId: string, state: ChapterJobState) {
  const { chapter, follow } = await load(chapterId)
  const pages = (state.pages ?? []).filter((p) => existsSync(p))
  if (!pages.length || pages.length !== (state.pages ?? []).length) throw new Error('Downloaded pages are missing; the chapter will be downloaded again')
  const library = await chapterLibrary(follow.get('libraryId') as string | null)
  const root = library ? ((library.get('folders') as string[]) ?? [])[0] : null
  if (!library || !root) throw new Error('No manga or comics library with a folder to put this in. Add one, or pick a library for this series.')
  const info = follow.get('info') as FollowInfo
  const seriesName = follow.get('title') as string
  const numberText = (chapter.get('numberText') as string | null) ?? null
  const label = chapterLabel({ numberText, name: chapter.get('name') as string, volume: chapter.get('volume') as string | null })
  const workTitle = numberText ? `${seriesName} ${label}` : `${seriesName}: ${chapter.get('name')}`

  // The work: the one from an earlier download of this chapter, or a new one in the series.
  let work = chapter.get('workId') ? await Work.findByPk(chapter.get('workId') as string) : null
  // Another group's release of the same chapter is another copy of the same work.
  if (!work && chapter.get('number') !== null) {
    const twin = await ComicChapter.findOne({ where: { followId: follow.get('id'), number: chapter.get('number'), workId: { [Op.ne]: null } } })
    if (twin) work = await Work.findByPk(twin.get('workId') as string)
  }
  if (!work) {
    const credits: { name: string; role: ContributorRole }[] = [
      ...(info.authors ?? []).map((name) => ({ name, role: 'writer' as const })),
      ...(info.artists ?? []).filter((a) => !(info.authors ?? []).includes(a)).map((name) => ({ name, role: 'artist' as const }))
    ]
    work = await addWork(sequelize, {
      title: workTitle,
      language: info.lang && info.lang.length <= 8 && info.lang !== 'all' ? info.lang : undefined,
      contributors: credits,
      series: [{ name: seriesName, position: numberText ?? undefined }],
      externalIds: {}
    })
  }
  const workId = work.get('id') as string
  const manga = library.get('type') === 'manga'
  const comicInfo = chapterComicInfo({
    series: seriesName,
    chapter: {
      name: chapter.get('name') as string,
      numberText,
      volume: (chapter.get('volume') as string | null) ?? null,
      scanlator: (chapter.get('scanlator') as string | null) ?? null,
      url: (chapter.get('url') as string | null) ?? null,
      uploadedAt: (chapter.get('uploadedAt') as Date | null) ?? null
    },
    info,
    pages: pages.length,
    manga,
    arc: await arcOf(workId)
  })

  const folder = path.join(root, safeSegment(seriesName) || 'Series')
  mkdirSync(folder, { recursive: true })
  const group = chapter.get('scanlator') ? ` [${safeSegment(chapter.get('scanlator') as string)}]` : ''
  const fileLabel = numberText ? `${chapter.get('volume') ? `Vol. ${chapter.get('volume')} ` : ''}Ch. ${paddedNumber(numberText)}` : safeSegment(chapter.get('name') as string)
  const target = freeName(folder, `${safeSegment(seriesName) || 'Series'} - ${fileLabel}${group}.cbz`)
  // Packed on the helper thread: a chapter can be hundreds of megabytes of pages.
  await offload('comics/pack', 'packCbz', [target, buildComicInfo(comicInfo), pages])

  const uploaded = chapter.get('uploadedAt') as Date | null
  const holding = await sequelize.transaction(async (transaction) => {
    const edition = await Edition.create(
      { workId, format: 'comic', pageCount: pages.length, language: comicInfo.LanguageISO, releaseDate: uploaded ? uploaded.toISOString().slice(0, 10) : null },
      { transaction }
    )
    const h = await Holding.create({ kind: 'local', libraryId: library.get('id'), folder, editionId: edition.get('id') }, { transaction })
    await File.create(
      { holdingId: h.get('id'), path: target, pathHash: pathHash(target), size: statSync(target).size, mime: 'application/vnd.comicbook+zip', mtime: new Date() },
      { transaction }
    )
    return h
  }).catch((err: unknown) => {
    // Not recorded, so not left behind: the next try would otherwise file a second copy beside it.
    rmSync(target, { force: true })
    throw err
  })
  work.set('status', 'available')
  await work.save()
  chapter.set({ status: 'downloaded', holdingId: holding.get('id'), workId, downloadedAt: new Date(), pageCount: pages.length, error: null, reason: null })
  await chapter.save()
  // Other groups' releases of the same chapter are no longer needed.
  await applyGroups(follow)
  rmSync(workDirFor(chapterId), { recursive: true, force: true })
  return { path: target, holdingId: holding.get('id') as string, workId }
}
