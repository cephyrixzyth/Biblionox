import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { Op, type Sequelize } from 'sequelize'
import type { JobQueue, StageContext } from '../jobs/queue.js'
import { Edition, File, Holding, HellfilesRun } from '../model/index.js'
import { ACTIONS, extOf, fits, isAction, type ActionId } from './actions.js'
import { FILE_STATUS, type FetchLike } from './client.js'
import { desk, drop, fromHellfilesPath, loadSettings, toHellfilesPath, type HellfilesSettings } from './config.js'
import { moveFile, putAside, replaceInboxFile, replaceLibraryFile } from './swap.js'

export const HELLFILES_FLOW_JOB = 'hellfiles.flow'
export const HELLFILES_FORGE_JOB = 'hellfiles.forge'
/** Variable a "Biblionox: Unpack archive" flow reads for where to put the files. */
export const UNPACK_VARIABLE = 'BiblionoxUnpackTo'
const ACTIVE = ['queued', 'sending', 'waiting', 'collecting']

export interface RunRequest {
  action: ActionId
  /** A library file, or */
  fileId?: string
  /** a file in the inbox folder. */
  inboxPath?: string
  /** For "custom", or to use another flow than the action's own. */
  flowUid?: string
  requestedBy?: string | null
}

export interface RunOptions {
  /** Tests swap in a fake Hellfiles. */
  fetch?: FetchLike
  /** Called when an inbox run finishes, so the inbox is scanned again. */
  onInboxChanged?: () => Promise<void>
  /** Called when a library file's text may have changed, so search reads it again. */
  onFileChanged?: () => Promise<void>
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
  })

class Refused extends Error {
  status = 400
}

export const runJson = (r: HellfilesRun) => ({
  id: r.get('id') as string,
  kind: r.get('kind') as string,
  action: r.get('action') as string,
  status: r.get('status') as string,
  workId: (r.get('workId') as string | null) ?? null,
  holdingId: (r.get('holdingId') as string | null) ?? null,
  fileId: (r.get('fileId') as string | null) ?? null,
  jobId: (r.get('jobId') as string | null) ?? null,
  flowName: (r.get('flowName') as string | null) ?? null,
  name: path.basename(r.get('sourcePath') as string),
  resultName: r.get('resultPath') ? path.basename(r.get('resultPath') as string) : null,
  originalSize: r.get('originalSize') == null ? null : Number(r.get('originalSize')),
  finalSize: r.get('finalSize') == null ? null : Number(r.get('finalSize')),
  progress: Number(r.get('progress') ?? 0),
  summary: (r.get('summary') as string | null) ?? null,
  error: (r.get('error') as string | null) ?? null,
  createdAt: r.get('createdAt') as Date,
  finishedAt: (r.get('finishedAt') as Date | null) ?? null
})

/** The flow an action runs: the one picked for it in settings. */
export function flowFor(s: HellfilesSettings, action: ActionId, override?: string) {
  if (override) return { uid: override, name: null as string | null }
  const a = s.actions[action]
  if (s.transport === 'shared' && a?.flowUid) return { uid: a.flowUid, name: a.flowName ?? null }
  if (s.transport === 'upload' && a?.dropFlow) return { uid: null, name: a.flowName ?? null }
  throw new Refused(`No Hellfiles flow is chosen for "${action}"; pick one in Admin, Hellfiles`)
}

async function fileInfo(fileId: string) {
  const file = await File.findByPk(fileId, { include: [{ model: Holding, as: 'holding', include: [{ model: Edition, as: 'edition' }] }] })
  if (!file) throw new Refused('That file is not in the library')
  const holding = file.get('holding') as Holding
  const edition = holding.get('edition') as Edition
  return { file, holding, format: edition.get('format') as string, workId: edition.get('workId') as string }
}

/** Starts a run: checks it makes sense now, so the person hears at once rather than from a failed job. */
export async function startRun(queue: JobQueue, req: RunRequest): Promise<HellfilesRun> {
  if (!isAction(req.action)) throw new Refused('Unknown Hellfiles action')
  const s = await loadSettings()
  if (!s.enabled) throw new Refused('Hellfiles is turned off; turn it on in Admin, Hellfiles')
  const action = ACTIONS[req.action]
  let source: string
  const row: Record<string, unknown> = { kind: action.kind, action: action.id, status: 'queued', requestedBy: req.requestedBy ?? null }
  if (req.fileId) {
    if (action.inboxOnly) throw new Refused('This action is only for files in the inbox')
    const { file, holding, format, workId } = await fileInfo(req.fileId)
    source = file.get('path') as string
    if (!fits(action, source, format)) throw new Refused(`"${action.id}" can't take a .${extOf(source)} file`)
    Object.assign(row, { fileId: file.get('id'), holdingId: holding.get('id'), workId })
  } else if (req.inboxPath) {
    source = path.resolve(req.inboxPath)
    if (action.kind !== 'flow' || !fits(action, source)) throw new Refused(`"${action.id}" can't take a .${extOf(source)} file`)
  } else throw new Refused('Say which file to send')
  if (!existsSync(source)) throw new Refused('The file is missing on disk')
  if (action.kind === 'flow') {
    const flow = flowFor(s, action.id, req.flowUid)
    if (req.action === 'custom' && !flow.uid) throw new Refused('Choose the Hellfiles flow to run')
    if (action.id === 'unpack' && s.transport !== 'shared') throw new Refused('Unpacking needs shared folders, since Hellfiles writes the files straight into the inbox')
    Object.assign(row, { flowUid: flow.uid, flowName: flow.name })
  }
  const busy = await HellfilesRun.findOne({ where: { sourcePath: source, status: { [Op.in]: ACTIVE } } })
  if (busy) throw new Refused('Hellfiles is already working on this file')
  row.sourcePath = source
  row.originalSize = (await stat(source)).size
  const run = await HellfilesRun.create(row)
  const job = await queue.enqueue(action.kind === 'flow' ? HELLFILES_FLOW_JOB : HELLFILES_FORGE_JOB, { runId: run.get('id') })
  await run.update({ jobId: job.get('id') })
  return run
}

/** Every file of the given books that an action fits, for bulk runs. */
export async function filesForAction(action: ActionId, where: { libraryId?: string; workIds?: string[] }, limit = 500) {
  const info = ACTIONS[action]
  const holdings = await Holding.findAll({
    where: where.libraryId ? { libraryId: where.libraryId } : {},
    attributes: ['id'],
    include: [
      { model: Edition, as: 'edition', attributes: ['format', 'workId'], ...(where.workIds ? { where: { workId: { [Op.in]: where.workIds } } } : {}) },
      { model: File, as: 'files', attributes: ['id', 'path'] }
    ]
  })
  const out: string[] = []
  for (const h of holdings) {
    const format = (h.get('edition') as Edition).get('format') as string
    for (const f of (h.get('files') as File[]) ?? []) {
      if (!fits(info, f.get('path') as string, format)) continue
      // A forge action works on the whole audiobook, so one file of it is enough.
      out.push(f.get('id') as string)
      if (info.kind === 'forge') break
      if (out.length >= limit) return out
    }
  }
  return out.slice(0, limit)
}

/** Runs that are still going for a holding, or the latest ones. */
export async function runsFor(where: { holdingId?: string }, limit = 50) {
  return HellfilesRun.findAll({ where: where.holdingId ? { holdingId: where.holdingId } : {}, order: [['createdAt', 'DESC']], limit })
}

/** Bytes saved by every finished run that changed a file. */
export async function savedBytes(sequelize: Sequelize) {
  const rows = await HellfilesRun.findAll({ where: { status: 'done', finalSize: { [Op.ne]: null }, originalSize: { [Op.ne]: null } }, attributes: ['action', 'originalSize', 'finalSize'] })
  void sequelize
  let saved = 0
  const byAction: Record<string, { runs: number; saved: number }> = {}
  for (const r of rows) {
    const d = Number(r.get('originalSize')) - Number(r.get('finalSize'))
    saved += d
    const a = (byAction[r.get('action') as string] ??= { runs: 0, saved: 0 })
    a.runs++
    a.saved += d
  }
  return { runs: rows.length, saved, byAction }
}

/** The folder one run copies its file into and gets its result back in. */
export const stagingFor = (s: HellfilesSettings, runId: string) => path.join(s.stagingDir, runId)

async function load(runId: string) {
  const run = await HellfilesRun.findByPk(runId)
  if (!run) throw new Error('This Hellfiles run was deleted')
  return run
}

/** Marks a run failed and frees its staging folder; the book is left as it was. */
async function fail(run: HellfilesRun, s: HellfilesSettings, error: unknown, status: 'failed' | 'cancelled' = 'failed') {
  await run.update({ status, error: status === 'failed' ? String((error as Error)?.message ?? error).slice(0, 2000) : null, finishedAt: new Date() })
  await rm(stagingFor(s, run.get('id') as string), { recursive: true, force: true }).catch(() => undefined)
}

/** Wraps a stage so a failure is written on the run before the job records it. */
function guarded<P extends { runId: string }, S extends Record<string, unknown>>(name: string, body: (ctx: StageContext<P, S>, run: HellfilesRun, s: HellfilesSettings) => Promise<void>) {
  return {
    name,
    async run(ctx: StageContext<P, S>) {
      const run = await load(ctx.payload.runId)
      if (run.get('status') === 'cancelled') return
      const s = await loadSettings()
      try {
        await body(ctx, run, s)
        if (ctx.signal.aborted && ctx.signal.reason === 'cancel') await fail(run, s, null, 'cancelled')
      } catch (err) {
        if (ctx.signal.aborted && ctx.signal.reason === 'cancel') await fail(run, s, null, 'cancelled')
        else if (!ctx.signal.aborted) await fail(run, s, err)
        throw err
      }
    }
  }
}

interface FlowState extends Record<string, unknown> {
  remote?: string
  staged?: string
  unpackTo?: string
}

const isDrop = (remote: string) => remote.startsWith('drop:')

/** "hellfiles.flow": copy the file aside, hand it to Hellfiles, wait, and take the result back. */
export function defineHellfilesFlowJob(queue: JobQueue, options: RunOptions = {}) {
  queue.define<{ runId: string }, FlowState>(HELLFILES_FLOW_JOB, {
    // Hellfiles keeps its own retries; a failure is shown rather than sent again.
    maxAttempts: 1,
    stages: [
      guarded<{ runId: string }, FlowState>('send', async (ctx, run, s) => {
        const runId = run.get('id') as string
        const source = run.get('sourcePath') as string
        const dir = stagingFor(s, runId)
        await mkdir(dir, { recursive: true })
        // Hellfiles works on a copy, so nothing it does can touch the library before the result is checked.
        const staged = path.join(dir, path.basename(source))
        await run.update({ status: 'sending' })
        await copyFile(source, staged)
        ctx.state.staged = staged
        const variables: Record<string, string> = { BiblionoxRun: runId }
        if (run.get('action') === 'unpack') {
          const into = path.join(path.dirname(source), path.basename(source, path.extname(source)))
          await mkdir(into, { recursive: true })
          ctx.state.unpackTo = into
          variables[UNPACK_VARIABLE] = toHellfilesPath(into, s.mappings)
        }
        if (s.transport === 'shared') {
          const client = desk(s, options.fetch)
          const remotePath = toHellfilesPath(staged, s.mappings)
          await client.manuallyAdd(remotePath, run.get('flowUid') as string, variables)
          // Hellfiles doesn't say which record it made; look it up by the (unique) staged path.
          for (let i = 0; i < 30 && !ctx.signal.aborted; i++) {
            const uid = await client.findByPath(remotePath)
            if (uid) {
              ctx.state.remote = uid
              break
            }
            await sleep(1000, ctx.signal)
          }
          if (!ctx.state.remote && !ctx.signal.aborted) throw new Error(`Hellfiles didn't queue ${remotePath}. Check the path mapping: Hellfiles must see the staging folder`)
        } else {
          const number = s.actions[run.get('action') as ActionId]?.dropFlow
          if (!number) throw new Error('No FileDrop flow number is set for this action')
          ctx.state.remote = 'drop:' + (await drop(s, options.fetch).submit(staged, path.basename(source), number))
        }
        await run.update({ status: 'waiting', remoteId: ctx.state.remote ?? null })
      }),
      guarded<{ runId: string }, FlowState>('wait', async (ctx, run, s) => {
        const remote = ctx.state.remote ?? (run.get('remoteId') as string)
        for (;;) {
          if (ctx.signal.aborted) {
            if (ctx.signal.reason === 'cancel' && !isDrop(remote)) await desk(s, options.fetch).abort(remote)
            return
          }
          if (isDrop(remote)) {
            const st = await drop(s, options.fetch).status(remote.slice(5))
            if (/^complete/i.test(st.status)) return
            if (/fail|abort|cancel/i.test(st.status)) throw new Error(`Hellfiles couldn't finish the flow (${st.status})`)
          } else {
            const f = await desk(s, options.fetch).file(remote)
            if (!f) throw new Error('Hellfiles lost track of the file')
            if (f.status === FILE_STATUS.processed) return
            if (f.status === FILE_STATUS.failed) throw new Error(f.failureReason ? `Hellfiles: ${f.failureReason}` : 'The Hellfiles flow failed')
            if (f.status === FILE_STATUS.disabled) throw new Error('The Hellfiles flow is turned off')
          }
          await sleep(s.pollSec * 1000, ctx.signal)
        }
      }),
      guarded<{ runId: string }, FlowState>('collect', async (ctx, run, s) => {
        const runId = run.get('id') as string
        const action = ACTIONS[run.get('action') as ActionId]
        const source = run.get('sourcePath') as string
        const remote = ctx.state.remote ?? (run.get('remoteId') as string)
        const dir = stagingFor(s, runId)
        await run.update({ status: 'collecting' })
        if (action.id === 'unpack') {
          const into = ctx.state.unpackTo!
          const count = existsSync(into) ? (await readdir(into, { recursive: true })).length : 0
          if (!count) throw new Error('Hellfiles finished but put no files in the inbox')
          // The archive is set aside so the next scan doesn't unpack it again.
          const originalsDir = await putAside(source)
          await run.update({ status: 'done', resultPath: into, originalsDir, summary: `Unpacked ${count} files`, progress: 1, finishedAt: new Date() })
          await rm(dir, { recursive: true, force: true })
          await options.onInboxChanged?.()?.catch(() => undefined)
          return
        }
        // Take the result from where Hellfiles left it, or download it.
        const outDir = path.join(dir, 'result')
        await mkdir(outDir, { recursive: true })
        let result: string
        if (!isDrop(remote)) {
          const client = desk(s, options.fetch)
          const f = await client.file(remote)
          const local = f?.outputPath ? fromHellfilesPath(f.outputPath, s.mappings) : null
          const name = path.basename((f?.outputPath ?? '').replace(/\\/g, '/')) || path.basename(source)
          result = path.join(outDir, name)
          if (local && local !== ctx.state.staged && existsSync(local) && (await stat(local)).isFile()) await copyFile(local, result)
          else await client.download(remote, result)
        } else {
          const st = await drop(s, options.fetch).status(remote.slice(5))
          result = path.join(outDir, path.basename(st.result ?? '') || path.basename(source))
          await drop(s, options.fetch).download(remote.slice(5), result)
        }
        const size = (await stat(result)).size
        if (!size) throw new Error('Hellfiles sent back an empty file; the book was left as it was')
        if (action.output && extOf(result) !== action.output) {
          // A name without the new extension still holds the new format when the flow kept the old name.
          if (extOf(result) === extOf(source)) {
            const renamed = result.replace(/\.[^./\\]+$/, '') + '.' + action.output
            await moveFile(result, renamed)
            result = renamed
          } else throw new Error(`Hellfiles sent back a .${extOf(result)} file, not .${action.output}; the book was left as it was`)
        }
        let placed: { path: string; size: number; originalsDir: string | null }
        const fileId = run.get('fileId') as string | null
        if (fileId) {
          const file = await File.findByPk(fileId)
          if (!file) throw new Error('The book file was removed while Hellfiles worked on it')
          placed = await replaceLibraryFile(file, result, s.keepOriginals)
        } else {
          placed = await replaceInboxFile(source, result)
        }
        await run.update({ status: 'done', resultPath: placed.path, originalsDir: placed.originalsDir, finalSize: placed.size, progress: 1, finishedAt: new Date() })
        await rm(dir, { recursive: true, force: true })
        // The file is in place; a follow-up that can't be queued doesn't undo that.
        await (fileId ? options.onFileChanged?.() : options.onInboxChanged?.())?.catch(() => undefined)
      })
    ]
  })
}

/** Cancels a run: its job stops, and Hellfiles is asked to stop too. */
export async function cancelRun(queue: JobQueue, runId: string) {
  const run = await load(runId)
  if (!ACTIVE.includes(run.get('status') as string)) return run
  const jobId = run.get('jobId') as string | null
  if (jobId) await queue.cancel(jobId)
  const s = await loadSettings()
  // A job that hadn't started yet never sees the cancel, so the run is closed here as well.
  await run.reload()
  if (ACTIVE.includes(run.get('status') as string)) await fail(run, s, null, 'cancelled')
  return run
}

/** Files in the inbox the inbox rules send to Hellfiles. */
export function inboxActionFor(s: HellfilesSettings, file: string): ActionId | null {
  const ext = extOf(file)
  if (s.inbox.unpack && s.transport === 'shared' && ACTIONS.unpack.inputs.includes(ext)) return 'unpack'
  if (s.inbox.comics && ['cbr', 'cb7', 'cbt'].includes(ext)) return 'comic-cbz'
  if (s.inbox.ebooks && ['mobi', 'azw', 'azw3', 'prc', 'kf8', 'fb2', 'lit', 'pdb'].includes(ext)) return 'ebook-epub'
  return null
}

/** Inbox paths Hellfiles is working on now, which the inbox scan leaves alone. */
export async function busyInboxPaths(): Promise<Set<string>> {
  const rows = await HellfilesRun.findAll({ where: { fileId: null, status: { [Op.in]: ACTIVE } }, attributes: ['sourcePath'] })
  return new Set(rows.map((r) => r.get('sourcePath') as string))
}

/**
 * Applies the inbox rules: sends archives, CBR/CB7 comics and non-EPUB ebooks lying in the inbox
 * to Hellfiles. Returns how many were sent. Files with a run going are skipped.
 */
export async function applyInboxRules(queue: JobQueue, root: string): Promise<number> {
  const s = await loadSettings()
  if (!s.enabled || !(s.inbox.unpack || s.inbox.comics || s.inbox.ebooks)) return 0
  const busy = await busyInboxPaths()
  let sent = 0
  const walk = async (dir: string, depth: number) => {
    if (depth > 8) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) await walk(p, depth + 1)
      else if (e.isFile()) {
        const action = inboxActionFor(s, p)
        if (!action || busy.has(p)) continue
        if (action !== 'unpack' && !s.actions[action]?.flowUid && !s.actions[action]?.dropFlow) continue
        try {
          await startRun(queue, { action, inboxPath: p })
          sent++
        } catch {
          // One file that can't go (no flow picked, already busy) doesn't stop the rest.
        }
      }
    }
  }
  await walk(path.resolve(root), 0)
  return sent
}
