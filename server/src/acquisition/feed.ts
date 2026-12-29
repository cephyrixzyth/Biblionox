import { Op } from 'sequelize'
import { BlocklistEntry, Download, IndexerConnection, WantedItem, type AcquireFormat } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { recentReleases, type FoundRelease } from './connections.js'
import { ACTIVE_DOWNLOAD, grabBest } from './engine.js'
import { searchHold } from './retry.js'
import { bookFit, decide, waitMinutes, type Decision } from './release.js'
import { bookOf, bookWithSiblings, loadWork, profileRules } from './wanted.js'

/**
 * The regular feed check: reads each indexer's newest releases and grabs any that fit a wanted
 * book. It is cheap for indexers, so new releases are picked up between full searches.
 */
export async function feedSync(host: PluginHost) {
  const wanted = await WantedItem.findAll({ where: { status: 'wanted' }, limit: 2000 })
  if (!wanted.length) return { checked: 0, grabbed: 0, errors: [] as string[] }
  const kinds = [...new Set(wanted.map((w) => w.get('format') as AcquireFormat))]
  const indexers = await IndexerConnection.findAll({ where: { enabled: true, rss: true } })
  const releases = new Map<AcquireFormat, FoundRelease[]>()
  const errors: string[] = []
  for (const ix of indexers) {
    for (const kind of kinds.filter((k) => (ix.get('kinds') as string[]).includes(k))) {
      try {
        releases.set(kind, [...(releases.get(kind) ?? []), ...(await recentReleases(host, ix, kind))])
      } catch (err) {
        errors.push(`${ix.get('name')}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
  const blocked = new Set((await BlocklistEntry.findAll({ attributes: ['guid'] })).map((b) => b.get('guid') as string))
  let checked = 0
  let grabbed = 0
  for (const w of wanted) {
    const kind = w.get('format') as AcquireFormat
    const pool = releases.get(kind) ?? []
    if (!pool.length) continue
    if (await Download.count({ where: { wantedId: w.get('id'), status: { [Op.in]: [...ACTIVE_DOWNLOAD] } } })) continue
    if (await searchHold(w)) continue
    const work = await loadWork(w.get('workId') as string)
    if (!work) continue
    let book = bookOf(work)
    if (book.issue) book = await bookWithSiblings(work)
    const { rules } = await profileRules(w.get('profileId') as string | null, kind)
    // A quick title check first; full scoring only for names that could be the book.
    const decisions: (Decision & { release: FoundRelease })[] = []
    for (const r of pool) {
      if (bookFit(r.title, book) < 0.8) continue
      checked++
      if (!book.siblings && !book.issue) book = await bookWithSiblings(work)
      const d = decide(r, book, kind, rules, blocked) as Decision & { release: FoundRelease }
      if (!d.rejections.length && d.score >= (rules.minScore ?? 0)) decisions.push(d)
    }
    decisions.sort((a, b) => b.score - a.score)
    // Within the profile's delay nothing is taken yet; a later feed check or search picks it up.
    if (decisions[0] && waitMinutes(decisions[0], rules)) continue
    if (decisions.length && (await grabBest(host, w, decisions)).grabbed) grabbed++
  }
  return { checked, grabbed, errors }
}
