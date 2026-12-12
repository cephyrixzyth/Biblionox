import { Op } from 'sequelize'
import { visibleWorks, type Access } from '../auth/access.js'
import { inLibrary } from '../library/in-library.js'
import {
  Contributor,
  Edition,
  EditionContributor,
  File,
  Holding,
  ImportMap,
  Library,
  ProgressEvent,
  Series,
  Work,
  WorkContributor,
  WorkSeries
} from '../model/index.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (s: string) => UUID.test(s)

const LEGACY = 'listening-room'

/** Old item id (from an import) for a work, so apps that cached old ids keep working. */
export async function legacyIds(workIds: string[]): Promise<Map<string, string>> {
  if (!workIds.length) return new Map()
  const rows = await ImportMap.findAll({
    where: { source: LEGACY, sourceType: 'libraryItem', targetType: 'work', targetId: { [Op.in]: workIds } }
  })
  return new Map(rows.map((r) => [r.get('targetId') as string, r.get('sourceId') as string]))
}

/** Accepts an old item id or a work id. */
export async function resolveWorkId(id: string): Promise<string | null> {
  const mapped = await ImportMap.findOne({ where: { source: LEGACY, sourceType: 'libraryItem', sourceId: id } })
  if (mapped) return mapped.get('targetId') as string
  if (!isUuid(id)) return null
  return (await Work.findByPk(id)) ? id : null
}

export async function resolveLibraryId(id: string): Promise<string | null> {
  const mapped = await ImportMap.findOne({ where: { source: LEGACY, sourceType: 'library', sourceId: id } })
  if (mapped) return mapped.get('targetId') as string
  return isUuid(id) && (await Library.findByPk(id)) ? id : null
}

const workInclude = [
  { model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
  { model: WorkSeries, as: 'seriesLinks', include: [{ model: Series, as: 'series' }] },
  {
    model: Edition,
    as: 'editions',
    include: [
      { model: EditionContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
      { model: Holding, as: 'holdings', where: { kind: 'local' }, required: false, include: [{ model: File, as: 'files' }] }
    ]
  }
]

export async function loadWork(workId: string) {
  return Work.findByPk(workId, { include: workInclude })
}

async function loadWorks(ids: string[]) {
  if (!ids.length) return []
  const rows = await Work.findAll({ where: { id: { [Op.in]: ids } }, include: workInclude })
  const byId = new Map(rows.map((w) => [w.get('id') as string, w]))
  return ids.map((id) => byId.get(id)).filter((w): w is Work => !!w)
}

export async function listWorks(libraryId: string, limit: number, offset: number, access?: Access) {
  const where = { [Op.and]: [inLibrary(libraryId), ...(access ? [visibleWorks(access)] : [])] }
  const total = await Work.count({ where })
  // limit 0 means everything, as the legacy apps expect.
  const page = await Work.findAll({ attributes: ['id'], where, order: [['sortTitle', 'ASC'], ['id', 'ASC']], ...(limit ? { offset, limit } : {}) })
  const ids = page.map((w) => w.get('id') as string)
  const works: Work[] = []
  // Loaded in slices so a limit-0 request on a big library doesn't build one enormous query.
  for (let i = 0; i < ids.length; i += 200) works.push(...(await loadWorks(ids.slice(i, i + 200))))
  return { total, works }
}

interface Parts {
  audio?: { edition: Edition; holding: Holding; files: File[] }
  ebook?: { edition: Edition; holding: Holding; file: File }
}

export function partsOf(work: Work): Parts {
  const parts: Parts = {}
  for (const edition of (work.get('editions') as Edition[]) ?? []) {
    const holding = ((edition.get('holdings') as Holding[]) ?? [])[0]
    if (!holding) continue
    const files = ((holding.get('files') as File[]) ?? []).slice().sort((a, b) => ((a.get('trackIndex') as number) ?? 0) - ((b.get('trackIndex') as number) ?? 0))
    if (edition.get('format') === 'audiobook' && !parts.audio && files.length) parts.audio = { edition, holding, files }
    if (edition.get('format') === 'ebook' && !parts.ebook && files.length) parts.ebook = { edition, holding, file: files[0] }
  }
  return parts
}

const names = (credits: (WorkContributor | EditionContributor)[] | undefined, role: string) =>
  (credits ?? [])
    .filter((c) => c.get('role') === role)
    .map((c) => ({ id: (c.get('contributor') as Contributor).get('id') as string, name: (c.get('contributor') as Contributor).get('name') as string }))

function fileJson(f: File, index: number, startOffset: number, itemId: string) {
  const p = f.get('path') as string
  const id = f.get('id') as string
  return {
    index,
    ino: id,
    metadata: { filename: p.split('/').pop(), ext: '.' + p.split('.').pop(), path: p, size: Number(f.get('size') ?? 0) },
    duration: (f.get('durationSec') as number) ?? 0,
    mimeType: (f.get('mime') as string) ?? 'application/octet-stream',
    chapters: f.get('chapters'),
    startOffset,
    contentUrl: `/api/items/${itemId}/file/${id}`
  }
}

/** The item shape existing apps expect, built from the new model. */
export async function itemJson(work: Work, legacyId?: string) {
  const workId = work.get('id') as string
  const id = legacyId ?? (await legacyIds([workId])).get(workId) ?? workId
  const { audio, ebook } = partsOf(work)
  const authors = names(work.get('credits') as WorkContributor[], 'author')
  const narrators = names(audio ? (audio.edition.get('credits') as EditionContributor[]) : [], 'narrator').map((n) => n.name)
  const series = ((work.get('seriesLinks') as WorkSeries[]) ?? []).map((l) => ({
    id: (l.get('series') as Series).get('id'),
    name: (l.get('series') as Series).get('name'),
    sequence: l.get('position') ?? null
  }))
  let offset = 0
  const tracks = (audio?.files ?? []).map((f, i) => {
    const t = fileJson(f, i + 1, offset, id)
    offset += t.duration
    return { ...t, title: t.metadata.filename }
  })
  const chapters = tracks.flatMap((t) => ((t.chapters as { title: string; start: number; end: number }[]) ?? []).map((c) => ({ ...c, start: c.start + t.startOffset, end: c.end + t.startOffset }))).map((c, i) => ({ id: i, ...c }))
  const holding = audio?.holding ?? ebook?.holding
  const edition = audio?.edition ?? ebook?.edition
  const size = [...(audio?.files ?? []), ...(ebook ? [ebook.file] : [])].reduce((n, f) => n + Number(f.get('size') ?? 0), 0)
  const created = new Date(work.get('createdAt') as Date).getTime()
  const updated = new Date(work.get('updatedAt') as Date).getTime()
  return {
    id,
    ino: workId,
    libraryId: holding?.get('libraryId') ?? null,
    folderId: null,
    path: holding?.get('folder') ?? null,
    isFile: false,
    addedAt: created,
    updatedAt: updated,
    isMissing: false,
    isInvalid: false,
    mediaType: 'book',
    numFiles: tracks.length + (ebook ? 1 : 0),
    size,
    media: {
      id: workId,
      libraryItemId: id,
      coverPath: null,
      tags: [],
      metadata: {
        title: work.get('title'),
        subtitle: work.get('subtitle') ?? null,
        authors,
        authorName: authors.map((a) => a.name).join(', '),
        narrators,
        narratorName: narrators.join(', '),
        series,
        seriesName: series.map((s) => (s.sequence ? `${s.name} #${s.sequence}` : s.name)).join(', '),
        genres: [],
        publishedYear: (edition?.get('releaseDate') as string | null)?.slice(0, 4) ?? null,
        publishedDate: edition?.get('releaseDate') ?? null,
        publisher: edition?.get('publisher') ?? null,
        description: work.get('description') ?? null,
        isbn: edition?.get('isbn') ?? null,
        asin: edition?.get('asin') ?? null,
        language: work.get('language') ?? null,
        explicit: false,
        abridged: !!edition?.get('abridged')
      },
      audioFiles: tracks.map((t) => ({ index: t.index, ino: t.ino, metadata: t.metadata, duration: t.duration, mimeType: t.mimeType, chapters: t.chapters })),
      tracks,
      chapters,
      duration: offset,
      numTracks: tracks.length,
      numAudioFiles: tracks.length,
      numChapters: chapters.length,
      ebookFile: ebook ? { ino: ebook.file.get('id'), ebookFormat: (ebook.file.get('path') as string).split('.').pop(), metadata: fileJson(ebook.file, 0, 0, id).metadata } : null,
      ebookFormat: ebook ? (ebook.file.get('path') as string).split('.').pop() : null
    },
    libraryFiles: []
  }
}

/** Progress for one work in the old shape, from the newest event on its audio or ebook holding. */
export async function progressJson(userId: string, work: Work, legacyId?: string) {
  const { audio, ebook } = partsOf(work)
  const id = legacyId ?? (await legacyIds([work.get('id') as string])).get(work.get('id') as string) ?? (work.get('id') as string)
  const latest = async (h?: Holding) => (h ? ProgressEvent.findOne({ where: { userId, holdingId: h.get('id') }, order: [['at', 'DESC']] }) : null)
  const a = await latest(audio?.holding)
  const e = await latest(ebook?.holding)
  if (!a && !e) return null
  const duration = (audio?.files ?? []).reduce((n, f) => n + Number(f.get('durationSec') ?? 0), 0)
  const newest = [a, e].filter(Boolean).sort((x, y) => new Date(y!.get('at') as Date).getTime() - new Date(x!.get('at') as Date).getTime())[0]!
  return {
    id: `${userId}:${id}`,
    userId,
    libraryItemId: id,
    episodeId: null,
    mediaItemId: work.get('id'),
    mediaItemType: 'book',
    duration,
    progress: (a?.get('fraction') as number) ?? (e?.get('fraction') as number) ?? 0,
    currentTime: (a?.get('positionSec') as number) ?? 0,
    isFinished: !!newest.get('finished'),
    hideFromContinueListening: false,
    ebookLocation: (e?.get('locator') as string) ?? null,
    ebookProgress: (e?.get('fraction') as number) ?? 0,
    lastUpdate: new Date(newest.get('at') as Date).getTime(),
    startedAt: new Date(newest.get('at') as Date).getTime(),
    finishedAt: newest.get('finished') ? new Date(newest.get('at') as Date).getTime() : null
  }
}
