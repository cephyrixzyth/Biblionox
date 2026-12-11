import type { StoreCheck, StoreCredentials } from '@biblionox/sdk'
import { Op, type Sequelize } from 'sequelize'
import { notify } from '../acquisition/engine.js'
import type { JobQueue } from '../jobs/queue.js'
import { Job, StoreAccount, StoreTitle } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { callStore, dropStaleLinks, storeImportEnabled, acknowledgement, StoreError } from './accounts.js'
import { recordFailure, stageFetch, stageFile, stageLicence, stageUnlock, type DownloadState } from './pipeline.js'
import { syncAccount } from './sync.js'

export const STORE_SYNC_JOB = 'stores.sync'
export const STORE_DOWNLOAD_JOB = 'stores.download'
export const SYNC_EVERY = 12 * 3_600_000

const need = (host: PluginHost | undefined) => {
  if (!host) throw new Error('Plugins are not available')
  return host
}

/** Puts titles in the download queue. Titles already queued or downloading are left as they are. */
export async function queueDownloads(queue: JobQueue, titleIds: string[]) {
  const titles = await StoreTitle.findAll({ where: { id: { [Op.in]: titleIds }, status: { [Op.in]: ['new', 'failed', 'imported'] }, downloadable: true } })
  for (const t of titles) {
    t.set({ status: 'queued', progress: 0, error: null, errorKind: null })
    await t.save()
    await queue.enqueue(STORE_DOWNLOAD_JOB, { titleId: t.get('id') })
  }
  return titles.map((t) => t.get('id') as string)
}

/** Runs the plugin's read-only self-check and remembers the result on the account. */
export async function checkAccount(host: PluginHost, account: StoreAccount): Promise<StoreCheck[]> {
  let checks: StoreCheck[]
  try {
    checks = (await callStore<{ checks: StoreCheck[]; credentials?: StoreCredentials }>(host, account, 'test')).checks ?? []
  } catch (err) {
    checks = [{ name: 'sign-in', ok: false, detail: (err as Error).message }]
  }
  account.set({ lastCheck: checks, lastCheckAt: new Date() })
  await account.save()
  return checks
}

export function defineStoreJobs(queue: JobQueue, sequelize: Sequelize, host: PluginHost | undefined, options: { reschedule?: boolean } = {}) {
  queue.define<{ accountId?: string }, { synced?: number; added?: number; errors?: string[] }>(STORE_SYNC_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'sync',
        async run(ctx) {
          const scheduled = !ctx.payload.accountId
          try {
            if (!storeImportEnabled() || !(await acknowledgement())) return
            if (scheduled) await dropStaleLinks()
            const accounts = ctx.payload.accountId
              ? await StoreAccount.findAll({ where: { id: ctx.payload.accountId } })
              : await StoreAccount.findAll({ where: { status: 'linked', scan: true } })
            const errors: string[] = []
            let added = 0
            for (const account of accounts) {
              if (ctx.signal.aborted) break
              if (account.get('status') !== 'linked') continue
              // A scheduled round checks first, so a store change is reported before anything breaks.
              if (scheduled) {
                const failed = (await checkAccount(need(host), account)).filter((c) => c.ok === false)
                if (failed.length) {
                  errors.push(`${account.get('name')}: ${failed.map((c) => c.detail).join('; ')}`)
                  await notify(host, { event: 'store.attention', link: '#/stores', title: 'Store import needs attention', body: `${account.get('name')}: ${failed.map((c) => c.detail).join('; ')}`, level: 'warning' })
                  continue
                }
              }
              try {
                const r = await syncAccount(sequelize, need(host), account, ctx.signal)
                added += r.added.length
                if (account.get('autoDownload') && r.added.length) await queueDownloads(queue, r.added)
              } catch (err) {
                const message = err instanceof Error ? err.message : String(err)
                account.set('lastError', message)
                await account.save()
                errors.push(`${account.get('name')}: ${message}`)
                if (!ctx.payload.accountId) continue
                throw err
              }
            }
            ctx.state.synced = accounts.length
            ctx.state.added = added
            ctx.state.errors = errors
          } finally {
            if (scheduled && options.reschedule !== false) await queue.enqueue(STORE_SYNC_JOB, {}, { runAfter: new Date(Date.now() + SYNC_EVERY) })
          }
        }
      }
    ]
  })

  // Each stage records its failure on the title. A lost sign-in stops at once; anything else is
  // tried again with a growing pause, and marked failed after the last try.
  const guard =
    (fn: (titleId: string, state: DownloadState, signal: AbortSignal) => Promise<void>) =>
    async (ctx: { payload: { titleId: string }; state: DownloadState; signal: AbortSignal }) => {
      try {
        await fn(ctx.payload.titleId, ctx.state, ctx.signal)
      } catch (err) {
        if (ctx.signal.aborted) throw err
        const title = await StoreTitle.findByPk(ctx.payload.titleId)
        if (!title) return
        const stop = err instanceof StoreError && err.kind === 'sign-in'
        await recordFailure(title, err, stop)
        if (stop) {
          ctx.state.deferredUntil = 'never'
          return
        }
        throw err
      }
    }

  queue.define<{ titleId: string }, DownloadState>(STORE_DOWNLOAD_JOB, {
    maxAttempts: 3,
    backoff: (attempt) => 10 * 60_000 * 2 ** (attempt - 1),
    stages: [
      { name: 'licence', run: guard((id, state) => stageLicence(need(host), id, state, async (at) => void (await queue.enqueue(STORE_DOWNLOAD_JOB, { titleId: id }, { runAfter: at })))) },
      { name: 'download', run: guard((id, state, signal) => stageFetch(id, state, signal)) },
      { name: 'unlock', run: guard((id, state) => stageUnlock(id, state)) },
      { name: 'file', run: guard((id, state) => stageFile(sequelize, host, id, state)) }
    ]
  })

  queue.on('failed', (jobId: string) => {
    void (async () => {
      const job = await Job.findByPk(jobId)
      if (job?.get('type') !== STORE_DOWNLOAD_JOB) return
      const titleId = (job.get('payload') as { titleId?: string }).titleId
      if (titleId) await StoreTitle.update({ status: 'failed' }, { where: { id: titleId, status: { [Op.notIn]: ['imported', 'excluded'] } } })
    })().catch(() => undefined)
  })
}

/** Makes sure the regular store sync is waiting; called at startup. */
export async function scheduleStoreSync(queue: JobQueue) {
  if (!storeImportEnabled()) return
  const waiting = await Job.count({ where: { type: STORE_SYNC_JOB, status: { [Op.in]: ['queued', 'paused'] } } })
  if (!waiting) await queue.enqueue(STORE_SYNC_JOB, {}, { runAfter: new Date(Date.now() + 10 * 60_000) })
}
