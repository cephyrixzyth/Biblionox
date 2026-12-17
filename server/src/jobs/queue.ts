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
  private timer: NodeJS.Timeout | null = null
  private stopped = true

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

  /** Starts polling. Jobs left "running" by a previous process go back to the queue first. */
  async start() {
    this.stopped = false
    await this.recover()
    this.kick()
  }

  async stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    for (const c of this.running.values()) c.abort('shutdown')
    while (this.running.size) await new Promise((r) => setTimeout(r, 10))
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
    while (this.running.size < limit) {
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
    } catch (err) {
      if (err instanceof Interrupted || controller.signal.aborted) {
        // Paused or cancelled: the status was set by pause() or cancel(); a shutdown requeues it.
        if (controller.signal.reason === 'shutdown') await Job.update({ status: 'queued', lockedBy: null }, { where: { id, status: 'running' } })
        else await Job.update({ lockedBy: null }, { where: { id } })
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      const maxAttempts = job.get('maxAttempts') as number
      if (attempts < maxAttempts) {
        const delay = (def.backoff ?? defaultBackoff)(attempts)
        await Job.update({ status: 'queued', error: message, lockedBy: null, runAfter: new Date(Date.now() + delay) }, { where: { id, status: 'running' } })
        this.emit('retrying', id, message)
      } else {
        await Job.update({ status: 'failed', error: message, lockedBy: null, finishedAt: new Date() }, { where: { id, status: 'running' } })
        this.emit('failed', id, message)
      }
    }
  }
}
