import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { QueryTypes, Sequelize, type Transaction } from 'sequelize'
import { addWork, type EditionInput, type FileInput } from '../library/catalog.js'
import { upsertRead } from '../journal/service.js'
import { recordProgress } from '../library/progress.js'
import { Edition, Holding, ImportMap, Library, Podcast, PodcastEpisode, PodcastProgress, PodcastSubscription, User, type LibraryType } from '../model/index.js'
import { feedKey, sha256 } from '../podcasts/feed.js'

/** Reads a Listening Room (3.x) SQLite database and moves its library into Biblionox. */
export const SOURCE = 'listening-room'

export interface ImportReport {
  dryRun: boolean
  backup: string | null
  libraries: number
  users: number
  works: number
  editions: number
  files: number
  progress: number
  /** Podcast shows, their episodes, and places in episodes. */
  podcasts: number
  episodes: number
  episodeProgress: number
  alreadyImported: number
  skipped: { kind: string; id: string; reason: string }[]
}

type Row = Record<string, unknown>

interface SourceFile {
  index?: number
  duration?: number
  mimeType?: string
  exclude?: boolean
  chapters?: { title: string; start: number; end: number }[]
  metadata?: { path?: string; size?: number; mtimeMs?: number }
}

const parse = <T>(v: unknown, fallback: T): T => {
  if (v == null) return fallback
  if (typeof v !== 'string') return v as T
  try {
    return JSON.parse(v) as T
  } catch {
    return fallback
  }
}

const ROLE: Record<string, string> = { root: 'admin', admin: 'admin', user: 'user', guest: 'guest' }

function toFile(f: SourceFile): FileInput | null {
  const p = f.metadata?.path
  if (!p) return null
  return {
    path: p,
    size: f.metadata?.size,
    mtime: f.metadata?.mtimeMs ? new Date(f.metadata.mtimeMs) : undefined,
    mime: f.mimeType,
    trackIndex: f.index,
    durationSec: f.duration,
    chapters: f.chapters
  }
}

export interface ImportOptions {
  /** Path of the Listening Room database file. Only a copy of it is opened. */
  sourcePath: string
  dryRun?: boolean
  /** Path of the Biblionox SQLite file, copied before anything is written. */
  backupOf?: string
}

/**
 * Copies the database, with its write-ahead log if there is one, to a temporary folder. SQLite
 * needs to write beside a database that uses a log, even to read it, and the source is usually
 * on a read-only mount.
 */
function readableCopy(sourcePath: string): { file: string; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'listening-room-'))
  const file = path.join(dir, 'source.sqlite')
  copyFileSync(sourcePath, file)
  if (existsSync(`${sourcePath}-wal`)) copyFileSync(`${sourcePath}-wal`, `${file}-wal`)
  return { file, dir }
}

export async function importListeningRoom(target: Sequelize, options: ImportOptions): Promise<ImportReport> {
  const copy = readableCopy(options.sourcePath)
  const source = new Sequelize({
    dialect: 'sqlite',
    storage: copy.file,
    logging: false,
  })
  const report: ImportReport = {
    dryRun: !!options.dryRun,
    backup: null,
    libraries: 0,
    users: 0,
    works: 0,
    editions: 0,
    files: 0,
    progress: 0,
    podcasts: 0,
    episodes: 0,
    episodeProgress: 0,
    alreadyImported: 0,
    skipped: []
  }
  const q = (sql: string) => source.query<Row>(sql, { type: QueryTypes.SELECT })

  try {
    const libraries = await q('SELECT id, name, mediaType FROM libraries')
    const folders = await q('SELECT id, path, libraryId FROM libraryFolders')
    const users = await q('SELECT id, username, pash, type FROM users')
    const items = await q("SELECT id, libraryId, mediaId, mediaType, path, createdAt FROM libraryItems WHERE mediaType = 'book'")
    const books = new Map((await q('SELECT * FROM books')).map((b) => [b.id as string, b]))
    const authorRows = await q(
      'SELECT ba.bookId, a.name FROM bookAuthors ba JOIN authors a ON a.id = ba.authorId ORDER BY ba.createdAt'
    )
    const seriesRows = await q('SELECT bs.bookId, s.name, bs.sequence FROM bookSeries bs JOIN series s ON s.id = bs.seriesId')
    const progressRows = await q(
      "SELECT userId, mediaItemId, duration, currentTime, isFinished, ebookLocation, ebookProgress, updatedAt FROM mediaProgresses WHERE mediaItemType = 'book'"
    )
    const podcastItems = await q("SELECT id, libraryId, mediaId, path, createdAt FROM libraryItems WHERE mediaType = 'podcast'")
    const hasTable = async (name: string) => (await q(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${name}'`)).length > 0
    const podcastRows = podcastItems.length && (await hasTable('podcasts')) ? new Map((await q('SELECT * FROM podcasts')).map((p) => [p.id as string, p])) : new Map<string, Row>()
    const episodeRows = podcastRows.size && (await hasTable('podcastEpisodes')) ? await q('SELECT * FROM podcastEpisodes') : []
    const episodeProgressRows = podcastRows.size
      ? await q("SELECT userId, mediaItemId, duration, currentTime, isFinished, updatedAt FROM mediaProgresses WHERE mediaItemType = 'podcastEpisode'")
      : []

    const authorsByBook = group(authorRows, 'bookId')
    const seriesByBook = group(seriesRows, 'bookId')

    if (!options.dryRun && options.backupOf) {
      report.backup = `${options.backupOf}.pre-import-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
      copyFileSync(options.backupOf, report.backup)
    }

    const run = async (t: Transaction) => {
      const mapped = async (sourceType: string, sourceId: string) =>
        ImportMap.findOne({ where: { source: SOURCE, sourceType, sourceId }, transaction: t })
      const remember = async (sourceType: string, sourceId: string, targetType: string, targetId: string) => {
        if (!options.dryRun) await ImportMap.create({ source: SOURCE, sourceType, sourceId, targetType, targetId }, { transaction: t })
      }

      const libraryIds = new Map<string, string | undefined>()
      for (const lib of libraries) {
        const sid = lib.id as string
        const prior = await mapped('library', sid)
        if (prior) {
          libraryIds.set(sid, prior.get('targetId') as string)
          report.alreadyImported++
          continue
        }
        const type: LibraryType = lib.mediaType === 'podcast' ? 'podcasts' : 'books'
        const paths = folders.filter((f) => f.libraryId === sid).map((f) => f.path as string)
        report.libraries++
        if (options.dryRun) continue
        const created = await Library.create({ name: lib.name, type, folders: paths }, { transaction: t })
        libraryIds.set(sid, created.get('id') as string)
        await remember('library', sid, 'library', created.get('id') as string)
      }

      const userIds = new Map<string, string>()
      for (const u of users) {
        const sid = u.id as string
        const prior = await mapped('user', sid)
        if (prior) {
          userIds.set(sid, prior.get('targetId') as string)
          report.alreadyImported++
          continue
        }
        const clash = await User.findOne({ where: { username: u.username }, transaction: t })
        if (clash) {
          report.skipped.push({ kind: 'user', id: sid, reason: 'A user with this name already exists' })
          userIds.set(sid, clash.get('id') as string)
          continue
        }
        report.users++
        if (options.dryRun) {
          userIds.set(sid, `dry-run:${sid}`)
          continue
        }
        // Password hashes move as they are, so people keep their passwords.
        const created = await User.create({ username: u.username, passwordHash: u.pash, role: ROLE[u.type as string] ?? 'user' }, { transaction: t })
        userIds.set(sid, created.get('id') as string)
        await remember('user', sid, 'user', created.get('id') as string)
      }

      // Progress in the source is keyed by book id; remember which new holdings each book became.
      const holdingsByBook = new Map<string, { audio?: string; ebook?: string; workId?: string }>()

      for (const item of items) {
        const itemId = item.id as string
        const bookId = item.mediaId as string
        const prior = await mapped('libraryItem', itemId)
        if (prior) {
          report.alreadyImported++
          holdingsByBook.set(bookId, await holdingsOf(prior.get('targetId') as string, t))
          continue
        }
        const book = books.get(bookId)
        if (!book) {
          report.skipped.push({ kind: 'libraryItem', id: itemId, reason: 'No book record' })
          continue
        }
        const libraryId = libraryIds.get(item.libraryId as string)
        const audioFiles = parse<SourceFile[]>(book.audioFiles, []).filter((f) => !f.exclude)
        const ebookFile = parse<SourceFile | null>(book.ebookFile, null)
        const narrators = parse<string[]>(book.narrators, [])
        const editions: EditionInput[] = []
        const shared = {
          language: (book.language as string) || undefined,
          publisher: (book.publisher as string) || undefined,
          releaseDate: (book.publishedDate as string) || (book.publishedYear as string) || undefined
        }
        const audio = audioFiles.map(toFile).filter((f): f is FileInput => !!f)
        if (audio.length) {
          editions.push({
            format: 'audiobook',
            ...shared,
            isbn: (book.isbn as string) || undefined,
            asin: (book.asin as string) || undefined,
            abridged: !!book.abridged,
            durationSec: (book.duration as number) || undefined,
            contributors: narrators.map((name) => ({ name, role: 'narrator' as const })),
            holdings: [{ kind: 'local', libraryId, folder: item.path as string, files: audio }]
          })
        }
        const ebook = ebookFile ? toFile(ebookFile) : null
        if (ebook) {
          editions.push({ format: 'ebook', ...shared, holdings: [{ kind: 'local', libraryId, folder: item.path as string, files: [ebook] }] })
        }
        if (!editions.length) {
          report.skipped.push({ kind: 'libraryItem', id: itemId, reason: 'No audio or ebook files' })
          continue
        }
        report.works++
        report.editions += editions.length
        report.files += audio.length + (ebook ? 1 : 0)
        if (options.dryRun) {
          holdingsByBook.set(bookId, { audio: audio.length ? 'dry-run' : undefined, ebook: ebook ? 'dry-run' : undefined })
          continue
        }

        const work = await addWork(
          target,
          {
            title: (book.title as string) || 'Untitled',
            subtitle: (book.subtitle as string) || undefined,
            description: (book.description as string) || undefined,
            language: shared.language,
            externalIds: Object.fromEntries(
              [
                ['isbn', book.isbn],
                ['asin', book.asin]
              ].filter(([, v]) => v)
            ) as Record<string, string>,
            contributors: (authorsByBook.get(bookId) ?? []).map((a) => ({ name: a.name as string, role: 'author' as const })),
            series: (seriesByBook.get(bookId) ?? []).map((s) => ({ name: s.name as string, position: (s.sequence as string) || undefined })),
            editions,
            createdAt: item.createdAt ? new Date(item.createdAt as string) : undefined
          },
          t
        )
        const workId = work.get('id') as string
        await remember('libraryItem', itemId, 'work', workId)
        await remember('book', bookId, 'work', workId)
        holdingsByBook.set(bookId, await holdingsOf(workId, t))
      }

      await importPodcasts(t, libraryIds, userIds)

      for (const p of progressRows) {
        const bookId = p.mediaItemId as string
        const holdings = holdingsByBook.get(bookId)
        const userId = userIds.get(p.userId as string)
        if (!holdings || !userId) {
          report.skipped.push({ kind: 'progress', id: `${p.userId}:${bookId}`, reason: 'Book or user was not imported' })
          continue
        }
        const at = p.updatedAt ? new Date(p.updatedAt as string) : new Date()
        const finished = !!p.isFinished
        const duration = Number(p.duration) || 0
        const current = Number(p.currentTime) || 0
        if (holdings.audio && (current > 0 || finished)) {
          report.progress++
          if (!options.dryRun) {
            await recordProgress({
              userId,
              holdingId: holdings.audio,
              fraction: finished ? 1 : duration ? Math.min(1, current / duration) : 0,
              positionSec: current,
              finished,
              device: 'import',
              at
            }, t, { journal: false })
          }
        }
        const ebookFraction = Math.min(1, Math.max(0, Number(p.ebookProgress) || 0))
        if (holdings.ebook && (ebookFraction > 0 || p.ebookLocation)) {
          report.progress++
          if (!options.dryRun) {
            await recordProgress({
              userId,
              holdingId: holdings.ebook,
              fraction: ebookFraction,
              locator: (p.ebookLocation as string) || undefined,
              finished,
              device: 'import',
              at
            }, t, { journal: false })
          }
        }
        // A finished book becomes a read-through in the journal, once however often the import runs.
        if (finished && holdings.workId && !options.dryRun) {
          await upsertRead(
            { userId, workId: holdings.workId, source: 'listening-room', externalId: `${p.userId}:${bookId}`, outcome: 'finished', finishedAt: at },
            t
          )
        }
      }
    }

    // Shows, episodes and places in episodes. Every imported account follows every show, as every
    // account could see them before. Shows with no feed (uploaded by hand) are kept, and not checked.
    async function importPodcasts(t: Transaction, libraryIdsForImport: Map<string, string | undefined>, userIds: Map<string, string>) {
      const mapped = async (sourceType: string, sourceId: string) => ImportMap.findOne({ where: { source: SOURCE, sourceType, sourceId }, transaction: t })
      const remember = async (sourceType: string, sourceId: string, targetType: string, targetId: string) => {
        if (!options.dryRun) await ImportMap.create({ source: SOURCE, sourceType, sourceId, targetType, targetId }, { transaction: t })
      }
      const accountIds = [...new Set(userIds.values())].filter((id) => !id.startsWith('dry-run:'))
      const episodeIds = new Map<string, string>()
      for (const item of podcastItems) {
        const itemId = item.id as string
        const show = podcastRows.get(item.mediaId as string)
        if (!show) {
          report.skipped.push({ kind: 'podcast', id: itemId, reason: 'No podcast record' })
          continue
        }
        const prior = await mapped('podcast', itemId)
        if (prior) {
          report.alreadyImported++
          for (const m of await ImportMap.findAll({ where: { source: SOURCE, sourceType: 'podcastEpisode' }, transaction: t })) episodeIds.set(m.get('sourceId') as string, m.get('targetId') as string)
          continue
        }
        const feed = typeof show.feedURL === 'string' && /^https?:\/\//i.test(show.feedURL) ? show.feedURL : null
        const feedUrl = feed ?? `local://listening-room/${itemId}`
        const hash = feed ? feedKey(feed) : sha256(feedUrl)
        const existing = await Podcast.findOne({ where: { feedHash: hash }, transaction: t })
        if (existing) {
          report.skipped.push({ kind: 'podcast', id: itemId, reason: 'This feed is already followed here' })
          continue
        }
        const episodes = episodeRows.filter((e) => e.podcastId === show.id)
        report.podcasts++
        report.episodes += episodes.length
        if (options.dryRun) continue
        const keep = Number(show.maxEpisodesToKeep) || 0
        const created = await Podcast.create(
          {
            feedUrl,
            feedHash: hash,
            title: ((show.title as string) || 'Untitled podcast').slice(0, 500),
            author: (show.author as string) || null,
            description: (show.description as string) || null,
            imageUrl: typeof show.imageURL === 'string' && /^https?:/i.test(show.imageURL) ? show.imageURL : null,
            language: ((show.language as string) || '').slice(0, 35) || null,
            explicit: !!show.explicit,
            categories: parse<string[]>(show.genres, []).slice(0, 20),
            libraryId: libraryIdsForImport.get(item.libraryId as string) ?? null,
            folder: (item.path as string) || null,
            autoDownload: !!show.autoDownloadEpisodes,
            keepEpisodes: keep,
            lastCheckedAt: show.lastEpisodeCheck ? new Date(show.lastEpisodeCheck as string) : null,
            // Checked soon after the upgrade; shows without a feed are never checked.
            nextCheckAt: feed ? new Date() : new Date(Date.now() + 100 * 365 * 24 * 3600_000)
          },
          { transaction: t }
        )
        const podcastId = created.get('id') as string
        await remember('podcast', itemId, 'podcast', podcastId)
        for (const userId of accountIds) await PodcastSubscription.create({ userId, podcastId }, { transaction: t })
        for (const e of episodes) {
          const audio = parse<SourceFile | null>(e.audioFile, null)
          const extra = parse<{ guid?: string }>(e.extraData, {})
          const guid = extra.guid || (e.enclosureURL as string) || (e.id as string)
          const file = audio?.metadata?.path ?? null
          const published = e.publishedAt ? new Date(Number(e.publishedAt) || (e.publishedAt as string)) : e.pubDate ? new Date(e.pubDate as string) : null
          const row = await PodcastEpisode.create(
            {
              podcastId,
              guid,
              guidHash: sha256(guid),
              title: ((e.title as string) || 'Untitled episode').slice(0, 500),
              description: (e.description as string) || null,
              publishedAt: published && !Number.isNaN(published.getTime()) ? published : null,
              durationSec: audio?.duration ?? null,
              season: Number.parseInt(String(e.season ?? ''), 10) || null,
              episode: Number.parseInt(String(e.episode ?? ''), 10) || null,
              episodeType: ((e.episodeType as string) || '').slice(0, 20) || null,
              enclosureUrl: (e.enclosureURL as string) || null,
              enclosureType: (e.enclosureType as string) || null,
              enclosureSize: Number(e.enclosureSize) || null,
              status: file ? 'downloaded' : 'new',
              filePath: file,
              fileSize: audio?.metadata?.size ?? null,
              downloadedAt: file ? new Date((e.createdAt as string) ?? Date.now()) : null
            },
            { transaction: t }
          )
          episodeIds.set(e.id as string, row.get('id') as string)
          await remember('podcastEpisode', e.id as string, 'podcastEpisode', row.get('id') as string)
        }
      }
      for (const p of episodeProgressRows) {
        const episodeId = episodeIds.get(p.mediaItemId as string)
        const userId = userIds.get(p.userId as string)
        if (!episodeId || !userId || options.dryRun) {
          if (options.dryRun && podcastRows.size) report.episodeProgress++
          continue
        }
        const current = Number(p.currentTime) || 0
        if (!current && !p.isFinished) continue
        const exists = await PodcastProgress.findOne({ where: { userId, episodeId }, transaction: t })
        if (exists) continue
        await PodcastProgress.create(
          { userId, episodeId, positionSec: current, durationSec: Number(p.duration) || null, finished: !!p.isFinished, device: 'import', updatedAt: p.updatedAt ? new Date(p.updatedAt as string) : new Date() },
          { transaction: t }
        )
        report.episodeProgress++
      }
    }

    if (options.dryRun) {
      // Reads only; a transaction keeps lookups consistent and is rolled back.
      const t = await target.transaction()
      try {
        await run(t)
      } finally {
        await t.rollback()
      }
    } else {
      await target.transaction(run)
    }
    return report
  } finally {
    await source.close()
    rmSync(copy.dir, { recursive: true, force: true })
  }
}

async function holdingsOf(workId: string, transaction: Transaction) {
  const holdings = await Holding.findAll({
    where: { kind: 'local' },
    include: [{ model: Edition, as: 'edition', where: { workId } }],
    transaction
  })
  const result: { audio?: string; ebook?: string; workId?: string } = { workId }
  for (const h of holdings) {
    const format = (h.get('edition') as Edition).get('format')
    if (format === 'audiobook') result.audio = h.get('id') as string
    if (format === 'ebook') result.ebook = h.get('id') as string
  }
  return result
}

function group(rows: Row[], key: string) {
  const map = new Map<string, Row[]>()
  for (const r of rows) {
    const k = r[key] as string
    map.set(k, [...(map.get(k) ?? []), r])
  }
  return map
}
