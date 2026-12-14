import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { JobQueue } from '../src/jobs/queue.js'
import { initModels, Job } from '../src/model/index.js'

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
    await Job.update({ status: 'running', lockedBy: 'dead-worker', lockedAt: new Date(Date.now() - 1000), stage: 1 }, { where: { id } })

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
})
