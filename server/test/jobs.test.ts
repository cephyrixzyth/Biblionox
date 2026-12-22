import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { JobQueue } from '../src/jobs/queue.js'
import { thinProgressHistory, tidyOldRows } from '../src/housekeeping/jobs.js'
import { addWork } from '../src/library/catalog.js'
import { latestEvents } from '../src/library/progress.js'
import { AuthSession, Edition, Holding, initModels, Job, Library, ProgressEvent, User } from '../src/model/index.js'

const sequelize = createSequelize()
initModels(sequelize)

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
})
beforeEach(() => Job.destroy({ where: {} }))
afterAll(() => sequelize.close())

const reload = async (id: string) => (await Job.findByPk(id))!

describe('job queue', () => {
  it('never runs more jobs at once than its concurrency, however often it is kicked', async () => {
    const q = new JobQueue({ concurrency: 1, pollMs: 5 })
    let now = 0
    let most = 0
    q.define('slow', {
      stages: [{ name: 'wait', run: async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 15)); now-- } }]
    })
    await q.start()
    await Promise.all([1, 2, 3, 4, 5, 6].map(() => q.enqueue('slow')))
    for (let i = 0; i < 200 && (await Job.count({ where: { status: 'done' } })) < 6; i++) await new Promise((r) => setTimeout(r, 10))
    await q.stop()
    expect(await Job.count({ where: { status: 'done' } })).toBe(6)
    expect(most).toBe(1)
  })

  it('runs stages in order and keeps state between them', async () => {
    const q = new JobQueue()
    const seen: string[] = []
    q.define('two-step', {
      stages: [
        { name: 'a', run: async (ctx) => { seen.push('a'); (ctx.state as Record<string, unknown>).fromA = 41 } },
        { name: 'b', run: async (ctx) => { seen.push(`b:${(ctx.state as { fromA: number }).fromA + 1}`) } }
      ]
    })
    const job = await q.enqueue('two-step')
    await q.drain()
    expect(seen).toEqual(['a', 'b:42'])
    const done = await reload(job.get('id') as string)
    expect(done.get('status')).toBe('done')
    expect(done.get('progress')).toBe(1)
  })

  it('resumes after a crash at the stage it stopped, without repeating finished stages', async () => {
    const runs: string[] = []
    const first = new JobQueue()
    first.define('import', {
      stages: [
        { name: 'scan', run: async () => { runs.push('scan') } },
        { name: 'copy', run: async () => { runs.push('copy'); throw new Error('process killed') } }
      ],
      maxAttempts: 5,
      backoff: () => 0
    })
    const job = await first.enqueue('import')
    const id = job.get('id') as string
    // Simulate a kill in the middle of "copy": the job is left running and locked by a dead worker.
    await first.drain().catch(() => {})
    await Job.update({ status: 'running', lockedBy: 'dead-worker', lockedAt: new Date(Date.now() - 1000), stage: 1, attempts: 1 }, { where: { id } })

    const second = new JobQueue()
    second.define('import', {
      stages: [
        { name: 'scan', run: async () => { runs.push('scan-again') } },
        { name: 'copy', run: async () => { runs.push('copy-resumed') } }
      ]
    })
    expect(await second.recover()).toBe(1)
    await second.drain()
    expect(runs).not.toContain('scan-again')
    expect(runs).toContain('copy-resumed')
    expect((await reload(id)).get('status')).toBe('done')
  })

  it('retries with backoff and then fails with the error', async () => {
    const q = new JobQueue()
    let calls = 0
    q.define('flaky', { stages: [{ name: 'x', run: async () => { calls++; throw new Error(`boom ${calls}`) } }], maxAttempts: 2, backoff: () => 0 })
    const job = await q.enqueue('flaky')
    await q.drain()
    const failed = await reload(job.get('id') as string)
    expect(calls).toBe(2)
    expect(failed.get('status')).toBe('failed')
    expect(failed.get('error')).toBe('boom 2')

    let succeed = false
    q.define('flaky', { stages: [{ name: 'x', run: async () => { if (!succeed) throw new Error('no'); } }], maxAttempts: 1 })
    succeed = true
    expect(await q.retry(job.get('id') as string)).toBe(true)
    await q.drain()
    expect((await reload(job.get('id') as string)).get('status')).toBe('done')
  })

  it('does not start a stage when paused during the claim', async () => {
    const q = new JobQueue()
    const run = vi.fn(async () => {})
    q.define('claim-race', { stages: [{ name: 'work', run }] })
    const job = await q.enqueue('claim-race')
    const id = job.get('id') as string
    const lookup = vi.spyOn(Job, 'findByPk').mockImplementationOnce(async () => {
      expect(await q.pause(id)).toBe(true)
      return reload(id)
    })
    try {
      await q.drain()
      expect(run).not.toHaveBeenCalled()
      expect((await reload(id)).get()).toMatchObject({ status: 'paused', lockedBy: null })
    } finally {
      lookup.mockRestore()
    }
  })

  it('pauses, resumes and cancels', async () => {
    const q = new JobQueue()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let stageReady!: () => void
    const enteredStage = new Promise<void>((resolve) => (stageReady = resolve))
    let resumedRuns = 0
    q.define('long', {
      stages: [
        {
          name: 'wait',
          run: async (ctx) => {
            if (resumedRuns++ === 0) {
              await new Promise<void>((resolve) => {
                ctx.signal.addEventListener('abort', () => resolve())
                gate.then(resolve)
                stageReady()
              })
            }
          }
        }
      ]
    })
    const job = await q.enqueue('long')
    const id = job.get('id') as string
    const draining = q.drain()
    await enteredStage
    expect(await q.pause(id)).toBe(true)
    await draining
    expect((await reload(id)).get('status')).toBe('paused')

    expect(await q.resume(id)).toBe(true)
    await q.drain()
    expect((await reload(id)).get('status')).toBe('done')
    release()

    const other = await q.enqueue('long', {}, { runAfter: new Date(Date.now() + 60_000) })
    expect(await q.cancel(other.get('id') as string)).toBe(true)
    expect((await reload(other.get('id') as string)).get('status')).toBe('cancelled')
  })
  it('clears old finished jobs and dead sessions, and keeps what is still needed', async () => {
    const day = 86_400_000
    const ago = (days: number) => new Date(Date.now() - days * day)
    const job = (type: string, status: string, finishedAt: Date | null) => Job.create({ type, payload: {}, state: {}, status, runAfter: ago(100), finishedAt })
    const kept = [
      await job('podcasts.check', 'done', ago(3)),
      await job('library.scan', 'failed', ago(30)),
      await job('library.scan', 'queued', null),
      // A searchable PDF is found through its job.
      await job('pdf.ocr', 'done', ago(400))
    ]
    await job('podcasts.check', 'done', ago(15))
    await job('trackers.sync', 'cancelled', ago(20))
    await job('library.scan', 'failed', ago(61))
    const user = await User.create({ username: 'tidy', role: 'user' })
    const session = (expiresAt: Date, revokedAt: Date | null = null) =>
      AuthSession.create({ userId: user.get('id'), method: 'password', createdAt: ago(200), lastSeenAt: ago(200), expiresAt, revokedAt })
    const live = await session(new Date(Date.now() + day))
    const justExpired = await session(ago(2))
    await session(ago(31))
    await session(new Date(Date.now() + day), ago(40))

    expect(await tidyOldRows()).toEqual({ jobs: 3, sessions: 2 })
    expect((await Job.findAll()).map((j) => j.get('id')).sort()).toEqual(kept.map((j) => j.get('id')).sort())
    expect((await AuthSession.findAll({ where: { userId: user.get('id') } })).map((r) => r.get('id')).sort()).toEqual([live.get('id'), justExpired.get('id')].sort())
  })

  it('reports a job whose outcome could not be saved instead of crashing', async () => {
    const q = new JobQueue()
    const errors: unknown[] = []
    q.on('error', (e) => errors.push(e))
    q.define('doomed', { maxAttempts: 1, stages: [{ name: 'a', run: async () => { throw new Error('stage failed') } }] })
    await q.enqueue('doomed')
    // The database goes away between the stage failing and its failure being written down.
    const real = Job.update.bind(Job)
    let calls = 0
    const update = vi.spyOn(Job, 'update').mockImplementation(async (...args: Parameters<typeof Job.update>) => {
      if (++calls > 2) throw new Error('database is away')
      return real(...args) as never
    })
    const unhandled: unknown[] = []
    const onUnhandled = (e: unknown) => unhandled.push(e)
    process.on('unhandledRejection', onUnhandled)
    try {
      await q.drain().catch(() => undefined)
      await new Promise((r) => setTimeout(r, 30))
    } finally {
      update.mockRestore()
      process.off('unhandledRejection', onUnhandled)
    }
    expect(errors.map((e) => (e as Error).message)).toContain('database is away')
    expect(unhandled).toEqual([])
  })
  it('keeps one waiting run of a repeating job, whether the run works, fails or is cut short', async () => {
    const waiting = async () => (await Job.findAll({ where: { type: 'round', status: 'queued' } })).length
    let mode: 'ok' | 'throw' | 'hang' = 'ok'
    const q = new JobQueue({ pollMs: 5 })
    q.every('round', 60_000)
    q.define('round', {
      maxAttempts: 1,
      stages: [
        {
          name: 'go',
          run: async (ctx) => {
            if (mode === 'throw') throw new Error('feed is down')
            if (mode === 'hang') await new Promise<void>((r) => ctx.signal.addEventListener('abort', () => r()))
          }
        }
      ]
    })
    // Two left over by an older version: startup keeps one.
    await q.enqueue('round')
    await q.enqueue('round', {}, { runAfter: new Date(Date.now() + 5000) })
    await q.schedule('round', 0)
    expect(await waiting()).toBe(1)
    await q.drain()
    expect(await waiting()).toBe(1)
    const next = (await Job.findOne({ where: { type: 'round', status: 'queued' } }))!
    expect(new Date(next.get('runAfter') as Date).getTime()).toBeGreaterThan(Date.now() + 50_000)

    // A run that throws still leaves the next one waiting.
    mode = 'throw'
    await Job.update({ runAfter: new Date() }, { where: { id: next.get('id') } })
    await q.drain()
    expect((await reload(next.get('id') as string)).get('status')).toBe('failed')
    expect(await waiting()).toBe(1)

    // A run cut short by a shutdown goes back to waiting and no second one is added.
    mode = 'hang'
    await Job.update({ runAfter: new Date() }, { where: { type: 'round', status: 'queued' } })
    await q.start()
    await vi.waitFor(async () => expect(await Job.count({ where: { type: 'round', status: 'running' } })).toBe(1))
    await q.stop()
    expect(await waiting()).toBe(1)
    expect(await Job.count({ where: { type: 'round', status: 'running' } })).toBe(0)

    // A one-off run with a payload is not part of the schedule.
    mode = 'ok'
    await Job.destroy({ where: {} })
    await q.enqueue('round', { accountId: 'a' })
    await q.drain()
    expect(await waiting()).toBe(0)
  })
  it('lets a repeating job ask for its next run sooner', async () => {
    const q = new JobQueue()
    q.every('index', 3_600_000)
    q.define('index', { stages: [{ name: 'go', run: async (ctx) => ctx.runAgainIn(1000) }] })
    await q.enqueue('index')
    await q.drain()
    const next = (await Job.findOne({ where: { type: 'index', status: 'queued' } }))!
    expect(new Date(next.get('runAfter') as Date).getTime()).toBeLessThan(Date.now() + 5000)
  })
  it('gives up on a job that was left running by a dead server more often than it may be tried', async () => {
    const q = new JobQueue()
    let ran = 0
    q.define('crasher', { maxAttempts: 2, stages: [{ name: 'go', run: async () => { ran++ } }] })
    const job = await q.enqueue('crasher')
    await Job.update({ attempts: 2 }, { where: { id: job.get('id') } })
    await q.drain()
    expect(ran).toBe(0)
    expect((await reload(job.get('id') as string)).get('status')).toBe('failed')
  })
  it('thins old reading history to one place a day, keeping the first, the newest and recent ones', async () => {
    const day = 86_400_000
    const now = Date.UTC(2026, 5, 20, 12)
    const user = await User.create({ username: 'thin', role: 'user' })
    const lib = await Library.create({ name: 'Thin', type: 'books', folders: [] })
    const work = await addWork(sequelize, { title: 'Long Listen', editions: [{ format: 'audiobook', holdings: [{ kind: 'local', libraryId: lib.get('id') as string, files: [] }] }] })
    const holdingId = ((await Holding.findOne({ include: [{ model: Edition, as: 'edition', where: { workId: work.get('id') } }] }))!).get('id') as string
    const userId = user.get('id') as string
    const at = (daysAgo: number, second: number) => new Date(now - daysAgo * day + second * 1000)
    const rows = [
      // Two old days of listening, 100 places each.
      ...Array.from({ length: 100 }, (_, i) => ({ userId, holdingId, fraction: 0.1 + i / 1000, at: at(60, i) })),
      ...Array.from({ length: 100 }, (_, i) => ({ userId, holdingId, fraction: 0.3 + i / 1000, at: at(45, i) })),
      // Last week, kept in full.
      ...Array.from({ length: 50 }, (_, i) => ({ userId, holdingId, fraction: 0.5 + i / 1000, at: at(5, i) }))
    ]
    await ProgressEvent.bulkCreate(rows)
    expect(await thinProgressHistory(now, 0)).toBe(0)
    expect(await thinProgressHistory(now, 30)).toBe(197)
    const left = (await ProgressEvent.findAll({ where: { userId }, order: [['at', 'ASC']] })).map((e) => e.get('fraction') as number)
    expect(left).toHaveLength(53)
    // The first place ever, the last of each old day, then all of last week.
    expect(left.slice(0, 4).map((f) => Number(f.toFixed(3)))).toEqual([0.1, 0.199, 0.399, 0.5])
    expect(await thinProgressHistory(now, 30)).toBe(0)
    expect((await latestEvents(userId))[0].get('fraction')).toBeCloseTo(0.549)
  })
})
