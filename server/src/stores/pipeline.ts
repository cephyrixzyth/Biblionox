import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DownloadPart, DownloadPlan } from '@biblionox/sdk'
import { Op, type Sequelize } from 'sequelize'
import { notify } from '../acquisition/engine.js'
import { freeName, targetLibrary } from '../acquisition/import.js'
import { probe } from '../acquisition/media.js'
import { decrypt, encrypt } from '../acquisition/secrets.js'
import { DEFAULT_TEMPLATE, renderTemplate, safeSegment } from '../housekeeping/template.js'
import { pathHash } from '../library/paths.js'
import { moveIntoPlace } from '../library/place.js'
import { Edition, File, Holding, Setting, StoreAccount, StoreTitle, Work, type StoreErrorKind, type StoreTitleInfo } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { assertReady, callStore, StoreError } from './accounts.js'
import { formatOf } from './sync.js'
import { offload } from '../jobs/offload.js'
import { finishAudio } from './unlock.js'
import { mimeOf } from '../library/media-types.js'
import { say } from '../i18n/index.js'

export const DAILY_CAP_SETTING = 'stores.dailyCap'
export const AUDIO_FORMAT_SETTING = 'stores.audioFormat'
export const QUALITY_SETTING = 'stores.quality'
export const PDF_SETTING = 'stores.companionPdf'
export const DEFAULT_DAILY_CAP = 30
const DAY = 24 * 3_600_000
/** How long to leave an account alone after the store says it is downloading too much. */
export const THROTTLE_PAUSE = DAY

export async function storeSettings() {
  const get = async (k: string) => (await Setting.findByPk(k))?.get('value') as string | undefined
  const cap = Number(await get(DAILY_CAP_SETTING))
  return {
    dailyCap: Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_DAILY_CAP,
    audioFormat: (await get(AUDIO_FORMAT_SETTING)) === 'mp3' ? ('mp3' as const) : ('m4b' as const),
    quality: (await get(QUALITY_SETTING)) === 'normal' ? ('normal' as const) : ('high' as const),
    companionPdf: (await get(PDF_SETTING)) !== 'false'
  }
}

export const workRoot = () => path.join(process.env.CACHE_DIR ?? path.join(os.tmpdir(), 'biblionox-cache'), 'store-import')
export const workDirFor = (titleId: string) => path.join(workRoot(), titleId)

/** When the account may download again: after a store slow-down, or when the daily cap frees up. */
export async function nextSlot(account: StoreAccount): Promise<Date | null> {
  const paused = account.get('pausedUntil') as Date | null
  if (paused && paused > new Date()) return paused
  const { dailyCap } = await storeSettings()
  const since = new Date(Date.now() - DAY)
  const recent = await StoreTitle.findAll({
    where: { accountId: account.get('id'), downloadedAt: { [Op.gt]: since } },
    attributes: ['downloadedAt'],
    order: [['downloadedAt', 'ASC']]
  })
  if (recent.length < dailyCap) return null
  return new Date((recent[recent.length - dailyCap].get('downloadedAt') as Date).getTime() + DAY + 60_000)
}

/** Downloads one part, carrying on from a partial file when the server allows it. */
export async function fetchPart(part: DownloadPart, dest: string, signal: AbortSignal, onBytes?: (done: number, total: number | null) => Promise<void>) {
  const partial = `${dest}.part`
  const have = existsSync(partial) ? statSync(partial).size : 0
  const res = await fetch(part.url, { headers: { ...(part.headers ?? {}), ...(have ? { Range: `bytes=${have}-` } : {}) }, signal, redirect: 'follow' })
  if (res.status === 416 && have) {
    // Already complete.
  } else if (!res.ok || !res.body) {
    throw new StoreError(`The store's file server answered ${res.status} ${res.statusText}`.trim(), 'other')
  } else {
    const resumed = res.status === 206 && have > 0
    const length = Number(res.headers.get('content-length')) || null
    const total = length ? length + (resumed ? have : 0) : null
    let done = resumed ? have : 0
    let lastReport = 0
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        done += chunk.byteLength
        controller.enqueue(chunk)
      }
    })
    const timer = setInterval(() => {
      if (onBytes && Date.now() - lastReport > 2000) {
        lastReport = Date.now()
        void onBytes(done, total).catch(() => undefined)
      }
    }, 2000)
    try {
      await pipeline(Readable.fromWeb(res.body.pipeThrough(counter) as import('node:stream/web').ReadableStream), createWriteStream(partial, { flags: resumed ? 'a' : 'w' }))
    } finally {
      clearInterval(timer)
    }
    if (total && statSync(partial).size !== total) throw new StoreError('The download stopped early', 'other')
  }
  renameSync(partial, dest)
}

async function setTitle(title: StoreTitle, fields: Record<string, unknown>) {
  title.set(fields)
  await title.save()
}

/** A failure the person should see on the title. Returns the kind. */
export async function recordFailure(title: StoreTitle, err: unknown, final: boolean): Promise<StoreErrorKind> {
  const message = err instanceof Error ? err.message : String(err)
  let kind: StoreErrorKind = err instanceof StoreError ? (err.kind === 'sign-in' ? 'sign-in' : err.kind === 'throttled' ? 'throttled' : 'other') : 'other'
  if (kind === 'other') {
    if (/ENOSPC|no space/i.test(message)) kind = 'disk'
    else if (/fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|aborted|file server/i.test(message)) kind = 'network'
    else if (/key|licen[cs]e|decrypt|protection|play cleanly/i.test(message)) kind = /licen[cs]e/i.test(message) ? 'licence' : 'unlock'
  }
  await setTitle(title, { error: message.slice(0, 2000), errorKind: kind, attempts: (title.get('attempts') as number) + 1, ...(final ? { status: 'failed' } : {}) })
  return kind
}

export interface DownloadState extends Record<string, unknown> {
  deferredUntil?: string
  /** The plan, encrypted: it holds the title's keys. */
  plan?: string
  files?: string[]
  pdf?: string | null
  outputs?: string[]
}

async function openPlan(state: DownloadState): Promise<DownloadPlan> {
  if (!state.plan) throw new Error('The download plan is missing; queue the title again')
  return JSON.parse(await decrypt(state.plan)) as DownloadPlan
}

async function load(titleId: string) {
  const title = await StoreTitle.findByPk(titleId)
  if (!title) throw new Error('The store title was removed')
  const account = await StoreAccount.findByPk(title.get('accountId') as string)
  if (!account) throw new Error('The store account was removed')
  return { title, account }
}

/** Stage 1: checks the limits and asks the store for the files and keys. */
export async function stageLicence(host: PluginHost, titleId: string, state: DownloadState, requeue: (at: Date) => Promise<void>) {
  await assertReady()
  const { title, account } = await load(titleId)
  if (account.get('status') !== 'linked') throw new StoreError('The account needs to be linked again', 'sign-in')
  const slot = await nextSlot(account)
  if (slot) {
    state.deferredUntil = slot.toISOString()
    await setTitle(title, { status: 'queued', retryAfter: slot })
    await requeue(slot)
    return
  }
  await setTitle(title, { status: 'downloading', progress: 0, error: null, errorKind: null, retryAfter: null })
  const settings = await storeSettings()
  try {
    const plan = await callStore<DownloadPlan>(host, account, 'download', [
      title.get('storeId'),
      { quality: settings.quality, extra: title.get('extra') ?? undefined, region: title.get('region') ?? undefined }
    ])
    if (plan.unlock.kind === 'unsupported') throw new StoreError(plan.unlock.reason, 'other')
    if (!plan.parts?.length) throw new StoreError('The store listed no files for this title', 'other')
    delete plan.credentials
    state.plan = await encrypt(JSON.stringify(plan))
  } catch (err) {
    if (err instanceof StoreError && err.kind === 'throttled') {
      const until = new Date(Date.now() + THROTTLE_PAUSE)
      account.set({ pausedUntil: until, lastError: err.message })
      await account.save()
      await setTitle(title, { status: 'queued', retryAfter: until, error: err.message, errorKind: 'throttled' })
      state.deferredUntil = until.toISOString()
      await requeue(until)
      return
    }
    throw err
  }
}

/** Stage 2: downloads every part (and the companion PDF) into the work folder. */
export async function stageFetch(titleId: string, state: DownloadState, signal: AbortSignal) {
  if (state.deferredUntil) return
  const { title } = await load(titleId)
  const plan = await openPlan(state)
  const dir = workDirFor(titleId)
  mkdirSync(dir, { recursive: true })
  const files: string[] = []
  for (const [i, part] of plan.parts.entries()) {
    const dest = path.join(dir, `part-${String(i + 1).padStart(3, '0')}.${part.ext.replace(/[^a-z0-9]/gi, '') || 'bin'}`)
    if (!existsSync(dest)) {
      await fetchPart(part, dest, signal, async (done, total) => {
        const share = total ? done / total : 0
        await StoreTitle.update({ progress: (i + share) / plan.parts.length }, { where: { id: titleId } })
      })
    }
    files.push(dest)
  }
  state.files = files
  state.pdf = null
  if (plan.companionPdf && (await storeSettings()).companionPdf) {
    const dest = path.join(dir, 'companion.pdf')
    try {
      if (!existsSync(dest)) await fetchPart(plan.companionPdf, dest, signal)
      state.pdf = dest
    } catch {
      // The book matters; a missing PDF is not worth failing it for.
    }
  }
  await setTitle(title, { progress: 1 })
}

/** Stage 3: removes the copy protection and makes the library file. */
export async function stageUnlock(titleId: string, state: DownloadState) {
  if (state.deferredUntil) return
  const { title } = await load(titleId)
  await setTitle(title, { status: 'unlocking' })
  const plan = await openPlan(state)
  const info = title.get('info') as StoreTitleInfo
  const dir = workDirFor(titleId)
  const files = state.files ?? []
  if (!files.length) throw new Error('Nothing was downloaded')
  if (formatOf(title.get('kind') as string) === 'ebook') {
    const out = path.join(dir, 'book.epub')
    // Unpacks and repacks the whole book, so it runs on the helper thread.
    await offload('stores/unlock', 'finishEbook', [{ file: files[0], unlock: plan.unlock, out }])
    state.outputs = [out]
    return
  }
  const settings = await storeSettings()
  const out = path.join(dir, `book.${settings.audioFormat}`)
  const series = info.series?.[0]
  await finishAudio({
    parts: files,
    unlock: plan.unlock,
    out,
    format: settings.audioFormat,
    workDir: dir,
    chapters: plan.chapters,
    tags: { title: title.get('title') as string, authors: info.authors ?? [], narrators: info.narrators ?? [], year: info.releaseDate?.slice(0, 4), series: series?.name, position: series?.position, asin: info.asin }
  })
  state.outputs = [out]
}


/** Stage 4: files the book into the library and records the local copy next to the store copy. */
export async function stageFile(sequelize: Sequelize, host: PluginHost | undefined, titleId: string, state: DownloadState) {
  if (state.deferredUntil) return
  const { title, account } = await load(titleId)
  await setTitle(title, { status: 'filing' })
  const info = title.get('info') as StoreTitleInfo
  const format = formatOf(title.get('kind') as string) as 'ebook' | 'audiobook'
  const library = await targetLibrary((account.get('libraryId') as string | null) ?? null, format)
  const root = library ? ((library.get('folders') as string[]) ?? [])[0] : null
  if (!library || !root) throw new StoreError(`No ${format} library with a folder to put this in. Add one, or pick a library for this account.`, 'other')
  const template = ((library.get('settings') as { template?: string })?.template || DEFAULT_TEMPLATE).trim()
  const series = info.series?.[0]
  const folder = path.join(
    root,
    ...renderTemplate(template, {
      author: info.authors?.[0],
      authors: (info.authors ?? []).join(', '),
      title: title.get('title') as string,
      subtitle: info.subtitle,
      series: series?.name,
      position: series?.position,
      year: info.releaseDate?.slice(0, 4),
      narrator: info.narrators?.[0],
      isbn: info.isbn,
      format
    })
  )
  mkdirSync(folder, { recursive: true })
  const plan = await openPlan(state)
  const placed: { path: string; size: number; durationSec?: number; chapters?: { title: string; start: number; end: number }[] }[] = []
  /** What was moved into the library, and where it came from, in case filing fails further down. */
  const moved: { from: string; to: string }[] = []
  // The library is usually on another drive than the work folder, so this move is a long copy:
  // it must not hold up the server, and the book only takes its name once it is whole.
  const move = async (from: string, to: string) => {
    await moveIntoPlace(from, to)
    moved.push({ from, to })
  }
  for (const out of state.outputs ?? []) {
    const ext = path.extname(out).slice(1)
    const to = freeName(folder, `${safeSegment(title.get('title') as string) || 'Book'}.${ext}`)
    await move(out, to)
    const durationSec = format === 'audiobook' ? (await probe(to))?.durationSec : undefined
    const chapters = plan.chapters?.length ? plan.chapters.map((c) => ({ title: c.title, start: c.startMs / 1000, end: (c.startMs + c.lengthMs) / 1000 })) : undefined
    placed.push({ path: to, size: statSync(to).size, durationSec, chapters })
  }
  if (state.pdf && existsSync(state.pdf)) {
    const to = freeName(folder, `${safeSegment(title.get('title') as string) || 'Book'}.pdf`)
    await move(state.pdf, to)
    placed.push({ path: to, size: statSync(to).size })
  }
  const record = sequelize.transaction(async (transaction) => {
    let editionId: string | null = null
    const storeHolding = title.get('storeHoldingId') ? await Holding.findByPk(title.get('storeHoldingId') as string, { transaction }) : null
    if (storeHolding) editionId = storeHolding.get('editionId') as string
    if (!editionId) {
      if (!title.get('workId') || !(await Work.findByPk(title.get('workId') as string, { transaction }))) throw new Error('The book this title belongs to was removed; sync the account again')
      const e = await Edition.create({ workId: title.get('workId'), format, asin: info.asin, isbn: info.isbn }, { transaction })
      editionId = e.get('id') as string
    }
    const total = placed.reduce((n, p) => n + (p.durationSec ?? 0), 0)
    if (format === 'audiobook' && total) await Edition.update({ durationSec: total }, { where: { id: editionId, durationSec: null }, transaction })
    const h = await Holding.create({ kind: 'local', libraryId: library.get('id'), folder, editionId }, { transaction })
    for (const p of placed) {
      await File.create(
        {
          holdingId: h.get('id'),
          path: p.path,
          pathHash: pathHash(p.path),
          size: p.size,
          mime: mimeOf(p.path),
          durationSec: p.durationSec,
          chapters: p.chapters ?? [],
          mtime: new Date()
        },
        { transaction }
      )
    }
    return h
  })
  const holding = await record.catch(async (err) => {
    // Not recorded: the files go back to the work folder, so the next try starts from the same
    // place and the library is not left with a book it doesn't know about.
    for (const m of moved.reverse()) await moveIntoPlace(m.to, m.from).catch(() => undefined)
    throw err
  })
  await setTitle(title, { status: 'imported', progress: 1, localHoldingId: holding.get('id'), downloadedAt: new Date(), error: null, errorKind: null, retryAfter: null })
  if (title.get('workId')) await Work.update({ status: 'available' }, { where: { id: title.get('workId') } })
  rmSync(workDirFor(titleId), { recursive: true, force: true })
  await notify(host, { event: 'store.added', title: say('Store purchase added'), body: say('{title} from {account} is now in {library}.', { title: title.get('title') as string, account: account.get('name') as string, library: library.get('name') as string }) })
}
