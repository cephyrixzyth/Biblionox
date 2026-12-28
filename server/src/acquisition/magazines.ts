import type { Sequelize } from 'sequelize'
import { addPeriodicalIssue } from '../library/periodicals.js'
import { Follow, Library, Series, WantedItem } from '../model/index.js'
import { PeriodicalIssue } from '../model/periodicals.js'
import type { PluginHost } from '../plugins/host.js'
import { searchIndexers } from './connections.js'
import { isIssue, readIssue, type IssueName } from './issues.js'
import { normalise } from './release.js'

/**
 * Followed magazines. No catalogue lists a magazine's issues ahead of time, so the indexers are
 * asked what is out: each issue a release names is added and wanted, and from there it is
 * searched for, downloaded and filed like a book.
 */

/** At most this many issues are added at one check, newest first; the next check goes on from there. */
const MOST = 24
/** Cover dates run ahead of the day an issue is out, but not by more than this. */
const AHEAD_DAYS = 120

/** A library magazines can be filed in: the one asked for, or the first there is. */
export async function magazineLibrary(libraryId?: string | null) {
  const usable = (l: Library | null) => !!l && l.get('type') === 'periodicals' && ((l.get('folders') as string[]) ?? []).length > 0
  if (libraryId) {
    const l = await Library.findByPk(libraryId)
    return usable(l) ? l : null
  }
  return (await Library.findAll({ where: { type: 'periodicals' }, order: [['createdAt', 'ASC']] })).find(usable) ?? null
}

/** Releases that may be issues of a magazine: its own category first, then books, where some indexers put them. */
export async function searchMagazine(host: PluginHost, terms: string[], options: { interactive?: boolean } = {}) {
  const errors: { indexer: string; error: string }[] = []
  for (const magazine of [true, false]) {
    for (const term of terms) {
      const found = await searchIndexers(host, { term, title: term, kind: 'ebook', ...(magazine ? { magazine } : {}) }, options)
      errors.push(...found.errors)
      if (found.releases.length) return { releases: found.releases, errors }
    }
  }
  return { releases: [], errors }
}

/** Adds the issues that are out and not here yet. Returns the works to want. */
export async function findIssues(sequelize: Sequelize, host: PluginHost, follow: Follow) {
  const publication = follow.get('name') as string
  const weekly = !!follow.get('weekly')
  const since = follow.get('since') as string | null
  const { releases } = await searchMagazine(host, [publication])

  const others = new Map<string, string>()
  let names: { name: IssueName; date: string }[] = []
  for (const r of releases) {
    const name = readIssue(r.title, publication)
    if (!name) continue
    if ('other' in name) {
      others.set(normalise(name.other), name.other)
      continue
    }
    // A month alone doesn't say which issue of a weekly this is.
    if (name.date && weekly && !name.byDay) continue
    names.push({ name, date: name.date ?? (r.publishedAt ?? new Date().toISOString()).slice(0, 10) })
  }
  // Where releases carry dates, one with only a number may be the same issue again.
  if (names.some((n) => n.name.date)) names = names.filter((n) => n.name.date)
  const latest = new Date(Date.now() + AHEAD_DAYS * 86_400_000).toISOString().slice(0, 10)
  names = names.filter((n) => n.date <= latest && (!since || n.date >= since)).sort((a, b) => b.date.localeCompare(a.date))

  let seriesId = follow.get('seriesId') as string | null
  if (names.length && !(seriesId && (await Series.count({ where: { id: seriesId, kind: 'periodical' } })))) {
    const [series] = await Series.findOrCreate({ where: { name: publication, kind: 'periodical' } })
    seriesId = series.get('id') as string
    follow.set('seriesId', seriesId)
    await follow.save()
  }
  const known = seriesId
    ? (await PeriodicalIssue.findAll({ where: { seriesId } })).map((i) => ({ workId: i.get('workId') as string, date: i.get('issueDate') as string, label: i.get('issueLabel') as string | null, weekly }))
    : []
  const workIds = new Set<string>()
  let added = 0
  for (const { name, date } of names) {
    const have = known.find((k) => isIssue(name, k))
    if (have) {
      workIds.add(have.workId)
      continue
    }
    if (added >= MOST) continue
    const title = `${publication} — ${name.date ? (name.byDay ? date : date.slice(0, 7)) : `Issue ${name.label}`}`
    const workId = await addPeriodicalIssue(sequelize, { title }, { publication, title, issueDate: date, volume: null, issueLabel: name.label })
    known.push({ workId, date, label: name.label, weekly })
    workIds.add(workId)
    added++
  }
  // An issue fetched once and deleted since is not fetched again.
  const done = new Set((await WantedItem.findAll({ where: { workId: [...workIds], status: 'imported' }, attributes: ['workId'] })).map((w) => w.get('workId') as string))
  return { found: names.length, added, workIds: [...workIds].filter((id) => !done.has(id)), others: [...others].map(([key, title]) => ({ key: key.slice(0, 200), title })) }
}
