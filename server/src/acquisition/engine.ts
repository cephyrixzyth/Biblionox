import type { Release } from '@biblionox/sdk'
import { publish, type Publish } from '../notify/index.js'
import { Op } from 'sequelize'
import { BlocklistEntry, BookRequest, ClientConnection, Download, WantedItem, type AcquireFormat } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { clientFor, liveSettings, searchIndexers, type FoundRelease } from './connections.js'
import { searchMagazine } from './magazines.js'
import { noteFailure, searchHold } from './retry.js'
import { decide, rank, waitMinutes, type Decision } from './release.js'
import { bookWithSiblings, loadWork, profileRules } from './wanted.js'

export const ACTIVE_DOWNLOAD = ['sent', 'downloading', 'completed', 'importing'] as const

export interface SearchOutcome {
  decisions: (Decision & { release: FoundRelease })[]
  errors: { indexer: string; error: string }[]
}

/** Searches every indexer for one wanted item and scores what comes back. */
export async function searchWanted(host: PluginHost, wantedId: string, options: { interactive?: boolean } = {}): Promise<SearchOutcome & { wanted: WantedItem }> {
  const wanted = await WantedItem.findByPk(wantedId)
  if (!wanted) throw new Error('Wanted item not found')
  const work = await loadWork(wanted.get('workId') as string)
  if (!work) throw new Error('The book for this wanted item was removed')
  const kind = wanted.get('format') as AcquireFormat
  const book = await bookWithSiblings(work)
  const { rules } = await profileRules(wanted.get('profileId') as string | null, kind)
  const surname = book.authors[0]?.split(/\s+/).pop()
  const term = [book.title.replace(/[:(].*$/, '').trim(), surname].filter(Boolean).join(' ')
  let found = book.issue
    ? await searchMagazine(host, [`${book.issue.publication} ${book.issue.date.slice(0, 4)}`, book.issue.publication], options)
    : await searchIndexers(host, { term, title: book.title, author: book.authors[0], kind }, options)
  if (!found.releases.length && surname) {
    // Some indexers file books under the title alone.
    const again = await searchIndexers(host, { term: book.title.replace(/[:(].*$/, '').trim(), title: book.title, kind }, options)
    found = { releases: again.releases, errors: [...found.errors, ...again.errors] }
  }
  const blocked = new Set((await BlocklistEntry.findAll({ attributes: ['guid'] })).map((b) => b.get('guid') as string))
  const seen = new Set<string>()
  const unique = found.releases.filter((r) => (seen.has(`${r.indexerId}|${r.guid}`) ? false : (seen.add(`${r.indexerId}|${r.guid}`), true)))
  const decisions = rank(unique.map((r) => decide(r, book, kind, rules, blocked))) as SearchOutcome['decisions']
  const minScore = rules.minScore ?? 0
  for (const d of decisions) if (!d.rejections.length && d.score < minScore) d.rejections.push(`Score below ${minScore}`)
  return { decisions: rank(decisions) as SearchOutcome['decisions'], errors: found.errors, wanted }
}

/** Fetches a .torrent or .nzb for the client. Links that turn out to be magnets come back as such. */
async function fetchReleaseFile(release: Release): Promise<{ fileBase64?: string; magnet?: string }> {
  if (release.magnet || !release.downloadUrl) return {}
  try {
    let url = release.downloadUrl
    for (let hop = 0; hop < 5; hop++) {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000) })
      const location = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && location) {
        if (location.startsWith('magnet:')) return { magnet: location }
        url = new URL(location, url).href
        continue
      }
      if (!res.ok) return {}
      const bytes = Buffer.from(await res.arrayBuffer())
      return bytes.length ? { fileBase64: bytes.toString('base64') } : {}
    }
  } catch {
    // The client gets the link instead and may be able to reach it.
  }
  return {}
}

export interface GrabInput {
  release: FoundRelease | (Release & { indexerId?: string })
  workId: string
  format: AcquireFormat
  wantedId?: string | null
  origin: 'auto' | 'manual' | 'request'
  score?: number
}

/** Sends a release to the download client that handles its protocol and starts tracking it. */
export async function grab(host: PluginHost, input: GrabInput) {
  const client = await clientFor(input.release.protocol)
  if (!client) throw new Error(`No download client handles ${input.release.protocol} downloads`)
  const file = input.release.protocol === 'torrent' || input.release.protocol === 'usenet' ? await fetchReleaseFile(input.release) : {}
  const release = { ...input.release, ...(file.magnet ? { magnet: file.magnet } : {}) }
  const { ref } = await host.invoke<{ ref: string }>(client.get('pluginId') as string, 'download-client', 'add', [
    await liveSettings(client),
    { release, category: (client.get('category') as string) || undefined, fileBase64: file.fileBase64 }
  ])
  const download = await Download.create({
    wantedId: input.wantedId ?? null,
    workId: input.workId,
    format: input.format,
    indexerId: input.release.indexerId ?? null,
    clientId: client.get('id'),
    protocol: input.release.protocol,
    title: input.release.title.slice(0, 500),
    guid: input.release.guid.slice(0, 500),
    release: { ...release, score: input.score },
    ref,
    status: 'sent',
    origin: input.origin
  })
  if (input.wantedId) {
    await WantedItem.update({ status: 'grabbed' }, { where: { id: input.wantedId } })
    await BookRequest.update({ status: 'downloading' }, { where: { wantedId: input.wantedId, status: { [Op.in]: ['approved', 'failed'] } } })
  }
  return download
}

/** A client that is down refuses everything; after this many refusals the book waits instead. */
const HANDOVERS = 3

/**
 * Hands over the best of these releases that a client will take, trying the next when one is
 * refused. When every one tried is refused, the book waits before the next search.
 */
export async function grabBest(host: PluginHost, wanted: WantedItem, usable: (Decision & { release: FoundRelease })[]): Promise<{ grabbed: string | null; reason?: string }> {
  let refused = 0
  let problem = ''
  for (const d of usable) {
    // A protocol with no client is skipped in favour of the next best release.
    if (!(await clientFor(d.release.protocol))) continue
    try {
      const download = await grab(host, {
        release: d.release,
        workId: wanted.get('workId') as string,
        format: wanted.get('format') as AcquireFormat,
        wantedId: wanted.get('id') as string,
        origin: wanted.get('requestId') ? 'request' : 'auto',
        score: d.score
      })
      return { grabbed: download.get('id') as string }
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err)
      if (++refused >= HANDOVERS) break
    }
  }
  if (!refused) return { grabbed: null, reason: 'No download client for the protocols found' }
  await noteFailure(wanted.get('id') as string)
  return { grabbed: null, reason: `The download client refused the release: ${problem}` }
}

/**
 * The automatic path: search, then grab the best usable release. A person's "Search now" is not
 * held by the wait after a failure or by the limit for the week.
 */
export async function autoSearch(host: PluginHost, wantedId: string, options: { manual?: boolean } = {}): Promise<{ grabbed: string | null; reason?: string; held?: boolean }> {
  const wanted = await WantedItem.findByPk(wantedId)
  if (!wanted || wanted.get('status') !== 'wanted') return { grabbed: null, reason: 'Not wanted right now' }
  if (await Download.count({ where: { wantedId, status: { [Op.in]: [...ACTIVE_DOWNLOAD] } } })) return { grabbed: null, reason: 'Already downloading' }
  const hold = options.manual ? null : await searchHold(wanted)
  if (hold) return { grabbed: null, reason: hold, held: true }
  const { decisions } = await searchWanted(host, wantedId)
  wanted.set({ lastSearchedAt: new Date(), searchCount: (wanted.get('searchCount') as number) + 1 })
  await wanted.save()
  const best = decisions.find((d) => !d.rejections.length)
  if (!best) return { grabbed: null, reason: decisions.length ? 'Nothing passed the quality profile' : 'Nothing found' }
  // The profile's delay: give a better release time to turn up before taking the best so far.
  const { rules } = await profileRules(wanted.get('profileId') as string | null, wanted.get('format') as AcquireFormat)
  const wait = waitMinutes(best, rules)
  if (wait) return { grabbed: null, reason: `Waiting ${wait} min for a better release (delay profile)` }
  return grabBest(host, wanted, decisions.filter((x) => !x.rejections.length))
}

/** Tells the people an event is for (admins unless the message names users). Best effort: never throws. */
export async function notify(host: PluginHost | undefined, message: Omit<Publish, 'event'> & Partial<Pick<Publish, 'event'>>) {
  await publish({ ...message, event: message.event ?? 'server.message' }, host)
}

/**
 * Marks a download failed, puts the release on the blocklist so it isn't picked again, and makes
 * the book wanted again. Returns the wanted id so the caller can search again.
 */
export async function failDownload(download: Download, reason: string, options: { blocklist?: boolean; backoff?: boolean } = {}) {
  download.set({ status: 'failed', error: reason })
  await download.save()
  if (options.blocklist !== false) {
    await BlocklistEntry.create({ guid: download.get('guid'), indexerId: download.get('indexerId'), title: download.get('title'), reason, workId: download.get('workId') })
  }
  const wantedId = download.get('wantedId') as string | null
  if (wantedId) {
    const [back] = await WantedItem.update({ status: 'wanted' }, { where: { id: wantedId, status: 'grabbed' } })
    if (back && options.backoff !== false) await noteFailure(wantedId)
  }
  return wantedId
}

/** Removes a finished download from its client, unless it is still seeding. */
export async function cleanUpClient(host: PluginHost, download: Download, seeding: boolean) {
  const client = await ClientConnection.findByPk(download.get('clientId') as string)
  if (!client || !client.get('removeAfterImport') || seeding || !download.get('ref')) return false
  try {
    await host.invoke(client.get('pluginId') as string, 'download-client', 'remove', [await liveSettings(client), download.get('ref'), false])
    return true
  } catch {
    return false
  }
}
