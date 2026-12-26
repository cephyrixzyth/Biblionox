import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { Op, type Transaction } from 'sequelize'
import { Job } from '../model/index.js'

export type JobStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'

export interface StageContext<P = Record<string, unknown>, S = Record<string, unknown>> {
  jobId: string
  payload: P
  /** Saved after every stage, so the next stage (or a restart) sees it. */
  state: S
  /** Reports progress within the stage, 0 to 1. */
  progress(fraction: number): Promise<void>
  /** Aborted when the job is paused or cancelled; long stages should check it. */
  signal: AbortSignal
  /** For a repeating job (see JobQueue.every): the wait before the next run, instead of the usual one. */
  runAgainIn(ms: number): void
}

export interface Stage<P = Record<string, unknown>, S = Record<string, unknown>> {
  name: string
  run(ctx: StageContext<P, S>): Promise<void>
}

export interface JobDefinition<P = Record<string, unknown>, S = Record<string, unknown>> {
  stages: Stage<P, S>[]
  maxAttempts?: number
  /** Delay before retry n (1-based), in milliseconds. */
  backoff?: (attempt: number) => number
}

class Interrupted extends Error {}

const defaultBackoff = (attempt: number) => Math.min(60_000 * 2 ** (attempt - 1), 3_600_000)

/**
 * A job queue kept in the database. Each job runs as a list of stages; the next stage index and
 * a state object are saved after each stage, so a killed server picks up where it stopped.
 */
export class JobQueue extends EventEmitter {
  readonly workerId = randomUUID()
  private definitions = new Map<string, JobDefinition>()
  private running = new Map<string, AbortController>()
  private repeating = new Map<string, () => number>()
  private timer: NodeJS.Timeout | null = null
  private stopped = true
  private stopping = false

  constructor(private readonly options: { concurrency?: number; pollMs?: number; staleLockMs?: number } = {}) {
    super()
  }

  define<P extends Record<string, unknown>, S extends Record<string, unknown>>(type: string, def: JobDefinition<P, S>) {
    this.definitions.set(type, def as unknown as JobDefinition)
  }

  async enqueue(type: string, payload: Record<string, unknown> = {}, options: { runAfter?: Date; transaction?: Transaction } = {}) {
    if (!this.definitions.has(type)) throw new Error(`Unknown job type: ${type}`)
    const def = this.definitions.get(type)!
    const job = await Job.create({
      type,
      payload,
      state: {},
      status: 'queued',
      runAfter: options.runAfter ?? new Date(),
      maxAttempts: def.maxAttempts ?? 3
    }, { transaction: options.transaction })
    if (options.transaction) options.transaction.afterCommit(() => this.kick())
    else this.kick()
    return job
  }

  /**
   * Makes a job type repeat: when a run with an empty payload ends, whether it worked or not,
   * the queue lines up the next one `everyMs` later. The job doesn't queue itself, so a failed
   * run can't end the schedule and a run cut short by a restart can't double it. Runs with a
   * payload (one account, one feed) are one-off and don't count. An interval of 0 means off.
   */
  every(type: string, everyMs: number | (() => number)) {
    this.repeating.set(type, typeof everyMs === 'function' ? everyMs : () => everyMs)
  }

  /**
   * Makes sure exactly one scheduled run of a repeating type is waiting; called at startup.
   * Extra waiting runs (left by older versions) are removed. With none, the first is due in `firstAfterMs`.
   */
  async schedule(type: string, firstAfterMs: number) {
    if (!this.repeating.has(type)) throw new Error(`Not a repeating job type: ${type}`)
    const [keep, ...extra] = await this.scheduledRuns(type, ['queued', 'paused', 'running'])
    for (const j of extra) await Job.destroy({ where: { id: j.get('id'), status: { [Op.in]: ['queued', 'paused'] } } })
    if (!keep && this.repeating.get(type)!() > 0) await this.enqueue(type, {}, { runAfter: new Date(Date.now() + firstAfterMs) })
  }

  /** Takes back the waiting run of a repeating type, for when its schedule changed or was turned off. */
  async unschedule(type: string) {
    for (const j of await this.scheduledRuns(type, ['queued', 'paused'])) await Job.destroy({ where: { id: j.get('id'), status: { [Op.in]: ['queued', 'paused'] } } })
  }

  private async scheduledRuns(type: string, statuses: JobStatus[]) {
    const rows = await Job.findAll({ where: { type, status: { [Op.in]: statuses } }, order: [['runAfter', 'ASC']] })
    return rows.filter((j) => !Object.keys((j.get('payload') as Record<string, unknown> | null) ?? {}).length)
  }

  private async scheduleNext(job: Job, requested: number | null) {
    const type = job.get('type') as string
    const every = this.repeating.get(type)
    if (!every || Object.keys((job.get('payload') as Record<string, unknown> | null) ?? {}).length) return
    const wait = requested ?? every()
    if (!(wait > 0)) return
    if ((await this.scheduledRuns(type, ['queued', 'paused'])).length) return
    await this.enqueue(type, {}, { runAfter: new Date(Date.now() + wait) })
  }

  /** Starts polling. Jobs left "running" by a previous process go back to the queue first. */
  async start() {
    this.stopped = false
    this.stopping = false
    await this.recover()
    this.kick()
  }

  async stop() {
    this.stopped = true
    this.stopping = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    // A tick already under way finishes first, without starting anything new.
    await this.ticks
    for (const c of this.running.values()) c.abort('shutdown')
    while (this.running.size) await new Promise((r) => setTimeout(r, 10))
    this.stopping = false
  }

  /** Requeues jobs whose lock is held by no live worker (a crash or restart). */
  async recover() {
    const staleBefore = new Date(Date.now() - (this.options.staleLockMs ?? 0))
    const [count] = await Job.update(
      { status: 'queued', lockedBy: null, lockedAt: null },
      { where: { status: 'running', [Op.or]: [{ lockedBy: { [Op.ne]: this.workerId } }, { lockedBy: null }], lockedAt: { [Op.lte]: staleBefore } } }
    )
    return count
  }

  async pause(id: string) {
    const [n] = await Job.update({ status: 'paused' }, { where: { id, status: { [Op.in]: ['queued', 'running'] } } })
    this.running.get(id)?.abort('pause')
    return n > 0
  }

  async resume(id: string) {
    const [n] = await Job.update({ status: 'queued', runAfter: new Date() }, { where: { id, status: 'paused' } })
    this.kick()
    return n > 0
  }

  async cancel(id: string) {
    const [n] = await Job.update(
      { status: 'cancelled', finishedAt: new Date() },
      { where: { id, status: { [Op.in]: ['queued', 'running', 'paused'] } } }
    )
    this.running.get(id)?.abort('cancel')
    return n > 0
  }

  /** Runs a failed or cancelled job again from the stage it stopped at. */
  async retry(id: string) {
    const [n] = await Job.update(
      { status: 'queued', attempts: 0, error: null, finishedAt: null, runAfter: new Date() },
      { where: { id, status: { [Op.in]: ['failed', 'cancelled'] } } }
    )
    this.kick()
    return n > 0
  }

  /** Runs whatever is due now and resolves once nothing is left to start (for tests and the CLI). */
  async drain() {
    for (;;) {
      const started = await this.tick()
      if (!started && !this.running.size) return
      await new Promise((r) => setTimeout(r, 5))
    }
  }

  private kick() {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.tick()
        .catch((err) => this.emit('error', err))
        .finally(() => {
          if (!this.stopped) this.timer = setTimeout(() => this.kick(), this.options.pollMs ?? 2000)
        })
    }, 0)
  }

  private ticks: Promise<unknown> = Promise.resolve()

  /**
   * One tick at a time. A job finishing kicks a new tick while the poller's may still be waiting
   * on claim(); run side by side, both saw room under the limit and together started more jobs
   * than the concurrency allows.
   */
  private tick(): Promise<number> {
    const run = this.ticks.then(() => this.tickOnce())
    this.ticks = run.catch(() => undefined)
    return run
  }

  private async tickOnce(): Promise<number> {
    let started = 0
    const limit = this.options.concurrency ?? 2
    // A tick already waiting when stop() is called must not start a job nobody will wait for.
    while (this.running.size < limit && !this.stopping) {
      const job = await this.claim()
      if (!job) break
      started++
      const controller = new AbortController()
      this.running.set(job.get('id') as string, controller)
      // execute() only throws when it can't save the job's outcome (the database is away). The
      // row stays "running" under this worker's lock and is put back by recover() on the next start.
      void this.execute(job, controller)
        .catch((err) => this.emit('error', err))
        .finally(() => {
          this.running.delete(job.get('id') as string)
          this.kick()
        })
    }
    return started
  }

  /** Takes the oldest due job. The status check in the update makes the claim safe across workers. */
  private async claim(): Promise<Job | null> {
    const types = [...this.definitions.keys()]
    if (!types.length) return null
    const candidates = await Job.findAll({
      where: { status: 'queued', runAfter: { [Op.lte]: new Date() }, type: { [Op.in]: types } },
      order: [['runAfter', 'ASC']],
      limit: 5
    })
    for (const c of candidates) {
      const [n] = await Job.update(
        { status: 'running', lockedBy: this.workerId, lockedAt: new Date() },
        { where: { id: c.get('id'), status: 'queued' } }
      )
      if (n === 1) return Job.findByPk(c.get('id') as string)
    }
    return null
  }

  private async execute(job: Job, controller: AbortController) {
    const id = job.get('id') as string
    const def = this.definitions.get(job.get('type') as string)!
    const stages = def.stages
    let stage = job.get('stage') as number
    const state = { ...(job.get('state') as Record<string, unknown>) }
    const attempts = (job.get('attempts') as number) + 1
    const maxAttempts = job.get('maxAttempts') as number
    let nextRunIn: number | null = null
    // A job that takes the whole server down is put back by recover() each time; without this
    // it would be tried on every start for ever.
    if (attempts > maxAttempts) {
      await Job.update({ status: 'failed', error: 'The server stopped each time this ran', lockedBy: null, finishedAt: new Date() }, { where: { id, status: 'running', lockedBy: this.workerId } })
      this.emit('failed', id, 'The server stopped each time this ran')
      await this.scheduleNext(job, null)
      return
    }
    const [started] = await Job.update({ attempts }, { where: { id, status: 'running', lockedBy: this.workerId } })
    if (!started) {
      await Job.update({ lockedBy: null }, { where: { id, status: { [Op.in]: ['paused', 'cancelled'] }, lockedBy: this.workerId } })
      return
    }
    this.emit('started', id)
    try {
      while (stage < stages.length) {
        if (controller.signal.aborted) throw new Interrupted()
        const base = stage / stages.length
        await stages[stage].run({
          jobId: id,
          payload: job.get('payload') as Record<string, unknown>,
          state,
          signal: controller.signal,
          runAgainIn: (ms) => {
            nextRunIn = ms
          },
          progress: async (f) => {
            await Job.update({ progress: base + Math.min(1, Math.max(0, f)) / stages.length }, { where: { id } })
          }
        })
        if (controller.signal.aborted) throw new Interrupted()
        stage++
        await Job.update({ stage, state, progress: stage / stages.length }, { where: { id, status: 'running' } })
        this.emit('stage', id, stage)
      }
      await Job.update({ status: 'done', progress: 1, finishedAt: new Date(), lockedBy: null, error: null }, { where: { id, status: 'running' } })
      this.emit('done', id)
      await this.scheduleNext(job, nextRunIn)
    } catch (err) {
      if (err instanceof Interrupted || controller.signal.aborted) {
        // Paused or cancelled: the status was set by pause() or cancel(); a shutdown requeues it.
        // A clean shutdown isn't a failed try, so it doesn't use one up.
        if (controller.signal.reason === 'shutdown') await Job.update({ status: 'queued', lockedBy: null, attempts: attempts - 1 }, { where: { id, status: 'running' } })
        else await Job.update({ lockedBy: null }, { where: { id } })
        // Cancelling one run of a repeating job doesn't end its schedule.
        if (controller.signal.reason === 'cancel') await this.scheduleNext(job, null)
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      if (attempts < maxAttempts) {
        const delay = (def.backoff ?? defaultBackoff)(attempts)
        await Job.update({ status: 'queued', error: message, lockedBy: null, runAfter: new Date(Date.now() + delay) }, { where: { id, status: 'running' } })
        this.emit('retrying', id, message)
      } else {
        await Job.update({ status: 'failed', error: message, lockedBy: null, finishedAt: new Date() }, { where: { id, status: 'running' } })
        this.emit('failed', id, message)
        await this.scheduleNext(job, nextRunIn)
      }
    }
  }
}
