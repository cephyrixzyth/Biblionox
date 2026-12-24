import { Op, type Sequelize, type Utils, type WhereOptions } from 'sequelize'
import { visibleWorkSql, type Access } from '../auth/access.js'
import { Contributor, Edition, File, Holding, Series, Work, WorkContributor, WorkSeries } from '../model/index.js'

/**
 * Queries for what a device can read: works with an ebook or comic edition held as local files.
 * Filters are subqueries rather than lists of ids, so they stay fast and stay inside SQL
 * Server's parameter limit on large libraries.
 */

export const DEVICE_FORMATS = ['ebook', 'comic'] as const

export const MIME: Record<string, string> = {
  epub: 'application/epub+zip',
  kepub: 'application/kepub+zip',
  pdf: 'application/pdf',
  cbz: 'application/vnd.comicbook+zip',
  cbr: 'application/vnd.comicbook-rar',
  cb7: 'application/x-cb7',
  mobi: 'application/x-mobipocket-ebook',
  azw3: 'application/vnd.amazon.ebook',
  fb2: 'application/x-fictionbook+xml',
  djvu: 'image/vnd.djvu',
  txt: 'text/plain'
}

export const extOf = (p: string) => {
  const name = p.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  if (name.endsWith('.kepub.epub')) return 'kepub'
  return name.includes('.') ? name.split('.').pop()! : ''
}

export interface CatalogFilter {
  libraryIds?: string[]
  /** The limits of the person the feed is for. */
  access?: Access
  /** Only these file extensions (e.g. epub for a Kobo). */
  extensions?: string[]
  contributorId?: string
  seriesId?: string
  query?: string
}

export class DeviceCatalog {
  constructor(private sequelize: Sequelize) {}

  private q(name: string) {
    return this.sequelize.getQueryInterface().quoteIdentifier(name)
  }

  private esc(value: string) {
    return this.sequelize.escape(value)
  }

  /** " AND <limits>" for a work aliased w, or nothing when the person has no limits. */
  private visibleAnd(filter: CatalogFilter) {
    const sql = filter.access ? visibleWorkSql(filter.access, `w.${this.q('id')}`, `w.${this.q('ageRating')}`) : null
    return sql ? ` AND ${sql}` : ''
  }

  /** SQL that is true when the work in the outer query has a readable local file. */
  private readableSql(workRef: string, filter: CatalogFilter, hint = '') {
    const q = (s: string) => this.q(s)
    const libs = filter.libraryIds?.length ? ` AND h.${q('libraryId')} IN (${filter.libraryIds.map((l) => this.esc(l)).join(', ')})` : ''
    const exts = filter.extensions?.length
      ? ` AND (${filter.extensions.map((x) => `LOWER(f.${q('path')}) LIKE ${this.esc(`%.${x.toLowerCase()}`)}`).join(' OR ')})`
      : ''
    return (
      `EXISTS (SELECT ${hint}1 FROM ${q('editions')} e JOIN ${q('holdings')} h ON h.${q('editionId')} = e.${q('id')} ` +
      `JOIN ${q('files')} f ON f.${q('holdingId')} = h.${q('id')} ` +
      `WHERE e.${q('workId')} = ${workRef} AND e.${q('format')} IN ('ebook', 'comic') AND h.${q('kind')} = 'local'${libs}${exts})`
    )
  }

  /** The same test as readableSql, as IN (subquery): the database can then start from the files instead of checking every book. */
  private readableIn(workRef: string, filter: CatalogFilter) {
    const q = (s: string) => this.q(s)
    const libs = filter.libraryIds?.length ? ` AND h.${q('libraryId')} IN (${filter.libraryIds.map((l) => this.esc(l)).join(', ')})` : ''
    const exts = filter.extensions?.length
      ? ` AND (${filter.extensions.map((x) => `LOWER(f.${q('path')}) LIKE ${this.esc(`%.${x.toLowerCase()}`)}`).join(' OR ')})`
      : ''
    return (
      `${workRef} IN (SELECT e.${q('workId')} FROM ${q('editions')} e JOIN ${q('holdings')} h ON h.${q('editionId')} = e.${q('id')} ` +
      `JOIN ${q('files')} f ON f.${q('holdingId')} = h.${q('id')} ` +
      `WHERE e.${q('format')} IN ('ebook', 'comic') AND h.${q('kind')} = 'local'${libs}${exts})`
    )
  }

  workWhere(filter: CatalogFilter): WhereOptions {
    const q = (s: string) => this.q(s)
    const workRef = `${q('Work')}.${q('id')}`
    // A search, author or series narrows the books first, so checking each of those is cheapest.
    // A whole-library feed is cheaper to build from the files side.
    const narrowed = this.narrowed(filter)
    const parts: Utils.Literal[] = []
    if (!narrowed) parts.push(this.sequelize.literal(this.readableIn(workRef, filter)))
    const visible = filter.access ? visibleWorkSql(filter.access, workRef, `${q('Work')}.${q('ageRating')}`) : null
    if (visible) parts.push(this.sequelize.literal(visible))
    if (filter.contributorId) {
      parts.push(this.sequelize.literal(`EXISTS (SELECT 1 FROM ${q('work_contributors')} wc WHERE wc.${q('workId')} = ${workRef} AND wc.${q('contributorId')} = ${this.esc(filter.contributorId)})`))
    }
    if (filter.seriesId) {
      parts.push(this.sequelize.literal(`EXISTS (SELECT 1 FROM ${q('work_series')} ws WHERE ws.${q('workId')} = ${workRef} AND ws.${q('seriesId')} = ${this.esc(filter.seriesId)})`))
    }
    if (filter.query?.trim()) {
      const like = this.esc(`%${filter.query.trim().toLowerCase().replace(/[%_\\]/g, '')}%`)
      const byAuthor = (collate = '') =>
        `SELECT wc.${q('workId')} FROM ${q('work_contributors')} wc JOIN ${q('contributors')} c ON c.${q('id')} = wc.${q('contributorId')} WHERE LOWER(c.${q('name')})${collate} LIKE ${like}`
      if (this.sequelize.getDialect() === 'mssql') {
        // SQL Server looks the author list up once per book when it is the second half of an OR, and
        // compares text by language rules, which is slow for "contains". Both sides are lower case
        // already, so the two lists are matched byte for byte and then joined: about a quarter of the time.
        const bytes = ' COLLATE Latin1_General_100_BIN2'
        parts.push(this.sequelize.literal(`${workRef} IN (SELECT w2.${q('id')} FROM ${q('works')} w2 WHERE LOWER(w2.${q('title')})${bytes} LIKE ${like} UNION ${byAuthor(bytes)})`))
      } else {
        parts.push(this.sequelize.literal(`(LOWER(${q('Work')}.${q('title')}) LIKE ${like} OR ${workRef} IN (${byAuthor()}))`))
      }
    }
    // MySQL otherwise turns this check into a join that reads every file before narrowing. It comes last
    // because MySQL checks conditions in the order given.
    if (narrowed) parts.push(this.sequelize.literal(this.readableSql(workRef, filter, this.sequelize.getDialect() === 'mysql' ? '/*+ NO_SEMIJOIN() */ ' : '')))
    return { [Op.and]: parts }
  }

  /** True when a search, author or series picks out some of the books. */
  private narrowed(filter: CatalogFilter) {
    return !!(filter.contributorId || filter.seriesId || filter.query?.trim())
  }

  /** The ids on one page, and how many works there are in all. */
  private async pageOfIds(filter: CatalogFilter, order: [string, string][], offset: number, limit: number) {
    const where = this.workWhere(filter)
    const idsOf = (rows: Work[]) => rows.map((w) => w.get('id') as string)
    if (this.narrowed(filter)) {
      const total = await Work.count({ where })
      return { total, ids: idsOf(await Work.findAll({ attributes: ['id'], where, order, offset, limit })) }
    }
    // Going through a whole library is the slow part, so the count comes along with the page.
    const rows = await Work.findAll({ attributes: ['id', [this.sequelize.literal('COUNT(*) OVER ()'), 'total']], where, order, offset, limit })
    // A page past the end has no rows to carry the count.
    const total = rows.length ? Number(rows[0].get('total')) : offset ? await Work.count({ where }) : 0
    return { total, ids: idsOf(rows) }
  }

  /** One page of works with everything a feed entry needs, in the requested order. */
  async works(filter: CatalogFilter, order: 'recent' | 'title' | 'series', offset: number, limit: number) {
    const sort: [string, string][] = order === 'recent' ? [['createdAt', 'DESC'], ['id', 'ASC']] : [['sortTitle', 'ASC'], ['id', 'ASC']]
    const { total, ids } = await this.pageOfIds(filter, sort, offset, limit)
    if (!ids.length) return { total, works: [] as Work[] }
    const full = await Work.findAll({
      where: { id: { [Op.in]: ids } },
      include: [
        { model: WorkContributor, as: 'credits', include: [{ model: Contributor, as: 'contributor' }] },
        { model: WorkSeries, as: 'seriesLinks', include: [{ model: Series, as: 'series' }] },
        {
          model: Edition,
          as: 'editions',
          required: false,
          where: { format: { [Op.in]: [...DEVICE_FORMATS] } },
          include: [{ model: Holding, as: 'holdings', required: false, where: { kind: 'local' }, include: [{ model: File, as: 'files' }] }]
        }
      ]
    })
    const byId = new Map(full.map((w) => [w.get('id') as string, w]))
    let works = ids.map((id) => byId.get(id)!).filter(Boolean)
    if (order === 'series' && filter.seriesId) {
      const pos = (w: Work) => {
        const link = ((w.get('seriesLinks') as WorkSeries[]) ?? []).find((l) => l.get('seriesId') === filter.seriesId)
        return parseFloat((link?.get('position') as string) ?? '') || Number.MAX_SAFE_INTEGER
      }
      works = works.sort((a, b) => pos(a) - pos(b))
    }
    return { total, works }
  }

  /** Authors (or series) that have at least one readable work, with paging. */
  async contributors(filter: CatalogFilter, offset: number, limit: number) {
    const q = (s: string) => this.q(s)
    const exists = this.sequelize.literal(
      `EXISTS (SELECT 1 FROM ${q('work_contributors')} wc JOIN ${q('works')} w ON w.${q('id')} = wc.${q('workId')} ` +
        `WHERE wc.${q('contributorId')} = ${q('Contributor')}.${q('id')} AND wc.${q('role')} IN ('author', 'writer') AND ${this.readableSql(`w.${q('id')}`, filter)}${this.visibleAnd(filter)})`
    )
    const where = { [Op.and]: [exists] }
    const total = await Contributor.count({ where })
    const rows = await Contributor.findAll({ where, order: [['name', 'ASC'], ['id', 'ASC']], offset, limit })
    return { total, rows }
  }

  async series(filter: CatalogFilter, offset: number, limit: number) {
    const q = (s: string) => this.q(s)
    const exists = this.sequelize.literal(
      `EXISTS (SELECT 1 FROM ${q('work_series')} ws JOIN ${q('works')} w ON w.${q('id')} = ws.${q('workId')} ` +
        `WHERE ws.${q('seriesId')} = ${q('Series')}.${q('id')} AND ${this.readableSql(`w.${q('id')}`, filter)}${this.visibleAnd(filter)})`
    )
    const where = { [Op.and]: [exists] }
    const total = await Series.count({ where })
    const rows = await Series.findAll({ where, order: [['name', 'ASC'], ['id', 'ASC']], offset, limit })
    return { total, rows }
  }
}

export interface FeedWork {
  id: string
  title: string
  subtitle?: string
  description?: string
  language?: string
  authors: { id: string; name: string }[]
  series: { id: string; name: string; position?: string }[]
  publisher?: string
  releaseDate?: string
  isbn?: string
  createdAt: Date
  updatedAt: Date
  files: { id: string; holdingId: string; ext: string; mime: string; size: number | null; name: string }[]
}

/** Flattens a loaded work into what OPDS and Kobo need. */
export function feedWork(w: Work): FeedWork {
  const credits = ((w.get('credits') as WorkContributor[]) ?? []).slice().sort((a, b) => ((a.get('position') as number) ?? 0) - ((b.get('position') as number) ?? 0))
  const editions = (w.get('editions') as Edition[]) ?? []
  const first = editions[0]
  const files: FeedWork['files'] = []
  for (const e of editions) {
    for (const h of (e.get('holdings') as Holding[]) ?? []) {
      for (const f of (h.get('files') as File[]) ?? []) {
        const p = f.get('path') as string
        const ext = extOf(p)
        if (!MIME[ext]) continue
        files.push({ id: f.get('id') as string, holdingId: h.get('id') as string, ext, mime: MIME[ext], size: Number(f.get('size') ?? 0) || null, name: p.split(/[\\/]/).pop()! })
      }
    }
  }
  return {
    id: w.get('id') as string,
    title: w.get('title') as string,
    subtitle: (w.get('subtitle') as string) ?? undefined,
    description: (w.get('description') as string) ?? undefined,
    language: (w.get('language') as string) ?? (first?.get('language') as string) ?? undefined,
    authors: credits
      .filter((c) => ['author', 'writer'].includes(c.get('role') as string))
      .map((c) => {
        const person = c.get('contributor') as Contributor
        return { id: person.get('id') as string, name: person.get('name') as string }
      }),
    series: ((w.get('seriesLinks') as WorkSeries[]) ?? []).map((l) => {
      const s = l.get('series') as Series
      return { id: s.get('id') as string, name: s.get('name') as string, position: (l.get('position') as string) ?? undefined }
    }),
    publisher: (first?.get('publisher') as string) ?? undefined,
    releaseDate: (first?.get('releaseDate') as string) ?? undefined,
    isbn: (first?.get('isbn') as string) ?? undefined,
    createdAt: w.get('createdAt') as Date,
    updatedAt: w.get('updatedAt') as Date,
    files
  }
}
