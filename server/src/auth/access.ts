import { tagSql } from '../library/tags.js'
import type { NextFunction, Request, Response } from 'express'
import { Op, type WhereOptions } from 'sequelize'
import { Edition, File, Holding, User, UserLibraryGrant, Work } from '../model/index.js'
import { getAuthConfig } from './config.js'

/**
 * What one person may see: which libraries, up to which age rating, without which tags, and
 * whether they may download. Admins see everything, unless they turn on kids mode.
 */
export interface Access {
  userId: string
  /** No limits at all: every library, rating and tag. */
  unrestricted: boolean
  /** null means every library. */
  libraryIds: string[] | null
  /** The highest age rating shown, or null for no limit. */
  maxAge: number | null
  /** Whether books with no age rating show when there is an age limit. */
  includeUnrated: boolean
  hiddenTags: string[]
  canDownload: boolean
  kidsMode: boolean
}

const cache = new WeakMap<Request, Access>()

export async function accessFor(user: User): Promise<Access> {
  const userId = user.get('id') as string
  const kidsMode = !!user.get('kidsMode')
  const admin = user.get('role') === 'admin'
  const all = admin || user.get('allLibraries') !== false
  const libraryIds = all ? null : (await UserLibraryGrant.findAll({ where: { userId }, attributes: ['libraryId'] })).map((g) => g.get('libraryId') as string)
  let maxAge = admin ? null : ((user.get('maxAgeRating') as number | null) ?? null)
  let includeUnrated = admin ? true : user.get('includeUnrated') !== false
  if (kidsMode) {
    const kidsMax = (await getAuthConfig()).kidsMaxAge
    maxAge = maxAge == null ? kidsMax : Math.min(maxAge, kidsMax)
    includeUnrated = false
  }
  const hiddenTags = admin ? [] : ((user.get('hiddenTags') as string[] | null) ?? []).map((t) => t.toLowerCase())
  const canDownload = admin || user.get('canDownload') !== false
  return {
    userId,
    unrestricted: libraryIds === null && maxAge === null && !hiddenTags.length,
    libraryIds,
    maxAge,
    includeUnrated,
    hiddenTags,
    canDownload,
    kidsMode
  }
}

/** The access already worked out for a request by requestAccess (readerAuth does this). */
export function cachedAccess(req: Request): Access | undefined {
  return cache.get(req)
}

/** The access of the person making a request, worked out once per request. */
export async function requestAccess(req: Request): Promise<Access> {
  const hit = cache.get(req)
  if (hit) return hit
  const a = await accessFor(req.user!)
  cache.set(req, a)
  return a
}

/**
 * SQL that is true for works this person may see, given expressions for a work's id and age
 * rating column. Null when they may see everything. Subqueries only, so it pages and counts in
 * the database however big the library.
 */
export function visibleWorkSql(a: Access, idExpr: string, ageExpr: string): string | null {
  if (a.unrestricted) return null
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  const parts: string[] = []
  if (a.libraryIds) {
    if (!a.libraryIds.length) return '1 = 0'
    parts.push(
      `${idExpr} IN (SELECT e.${c('workId')} FROM ${c('editions')} e JOIN ${c('holdings')} h ON h.${c('editionId')} = e.${c('id')} ` +
        `WHERE h.${c('libraryId')} IN (${a.libraryIds.map((id) => sequelize.escape(id)).join(', ')}))`
    )
  }
  if (a.maxAge != null) {
    const limit = `${ageExpr} <= ${Number(a.maxAge)}`
    parts.push(a.includeUnrated ? `(${ageExpr} IS NULL OR ${limit})` : `(${ageExpr} IS NOT NULL AND ${limit})`)
  }
  if (a.hiddenTags.length) {
    parts.push(`${idExpr} NOT IN (SELECT t.${c('workId')} FROM ${c('work_tags')} t WHERE ${tagSql(`t.${c('tag')}`, a.hiddenTags)})`)
  }
  return parts.length ? parts.join(' AND ') : null
}

/** A where-condition on the outer `Work` row (aliased Work, as Work.findAll uses). */
export function visibleWorks(a: Access, alias = 'Work'): WhereOptions {
  const sequelize = Work.sequelize!
  const c = (n: string) => sequelize.getQueryInterface().quoteIdentifier(n)
  const sql = visibleWorkSql(a, `${c(alias)}.${c('id')}`, `${c(alias)}.${c('ageRating')}`)
  return sql ? sequelize.literal(sql) : {}
}

/** Whether a copy is in a library this person may use. Copies in no library only show to people who see every library. */
export const holdingAllowed = (a: Access, libraryId: string | null | undefined) => a.libraryIds === null || (!!libraryId && a.libraryIds.includes(libraryId))

export async function canSeeWork(a: Access, workId: string): Promise<boolean> {
  if (a.unrestricted) return !!(await Work.findByPk(workId, { attributes: ['id'] }))
  return (await Work.count({ where: { [Op.and]: [{ id: workId }, visibleWorks(a)] } })) > 0
}

export async function canSeeHolding(a: Access, holdingId: string): Promise<boolean> {
  const h = await Holding.findByPk(holdingId, { attributes: ['id', 'libraryId', 'editionId'], include: [{ model: Edition, as: 'edition', attributes: ['workId'] }] })
  if (!h) return false
  if (a.unrestricted) return true
  return holdingAllowed(a, h.get('libraryId') as string | null) && canSeeWork(a, (h.get('edition') as Edition).get('workId') as string)
}

export async function canSeeFile(a: Access, fileId: string): Promise<boolean> {
  const f = await File.findByPk(fileId, { attributes: ['id', 'holdingId'] })
  return !!f && canSeeHolding(a, f.get('holdingId') as string)
}

/** Keeps only the work ids this person may see, in the same order. */
export async function filterVisibleWorkIds(a: Access, ids: string[]): Promise<string[]> {
  if (a.unrestricted || !ids.length) return ids
  const ok = new Set<string>()
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await Work.findAll({ attributes: ['id'], where: { [Op.and]: [{ id: { [Op.in]: ids.slice(i, i + 500) } }, visibleWorks(a)] } })
    for (const r of rows) ok.add(r.get('id') as string)
  }
  return ids.filter((id) => ok.has(id))
}

/** Refuses people whose downloads are turned off. */
export async function requireDownload(req: Request, res: Response, next: NextFunction) {
  try {
    if (!(await requestAccess(req)).canDownload) return void res.status(403).json({ error: 'Downloads are turned off for this account' })
    next()
  } catch (err) {
    next(err)
  }
}

/** Age ratings from ComicInfo and store listings, as the youngest age they suit. */
export function ageFromRating(text: string | null | undefined): number | null {
  if (!text) return null
  const t = text.trim().toLowerCase()
  const plus = /(\d{1,2})\s*\+/.exec(t)
  if (plus) return Math.min(21, Number(plus[1]))
  const table: Record<string, number> = {
    'early childhood': 3,
    everyone: 0,
    'kids to adults': 6,
    g: 0,
    pg: 8,
    teen: 13,
    m: 15,
    'ma15+': 15,
    mature: 17,
    'mature 17+': 17,
    'adults only': 18,
    'r18+': 18,
    'x18+': 18,
    'a18+': 18,
    'rating pending': -1,
    unknown: -1
  }
  const v = table[t]
  return v === undefined || v < 0 ? null : v
}
