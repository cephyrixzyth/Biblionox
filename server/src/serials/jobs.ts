import { Op, type Sequelize } from 'sequelize'
import { say } from '../i18n/index.js'
import type { JobQueue } from '../jobs/queue.js'
import { Edition, Holding, ProgressEvent, Serial, Work, WorkUserState } from '../model/index.js'
import { publish } from '../notify/index.js'
import { checkSerial } from './service.js'

export const SERIAL_JOB = 'serials.check'
const EVERY = 30 * 60_000

/** The people reading a serial: whoever added it, and anyone with a place or a status in the book. */
async function readersOf(serial: Serial): Promise<string[]> {
  const workId = serial.get('workId') as string
  const editions = (await Edition.findAll({ where: { workId }, attributes: ['id'] })).map((e) => e.get('id') as string)
  const holdings = (await Holding.findAll({ where: { editionId: { [Op.in]: editions } }, attributes: ['id'] })).map((h) => h.get('id') as string)
  const places = await ProgressEvent.findAll({ where: { holdingId: { [Op.in]: holdings } }, attributes: ['userId'], group: ['userId'], raw: true })
  const states = await WorkUserState.findAll({ where: { workId, status: { [Op.in]: ['reading', 'want', 'finished'] } }, attributes: ['userId'], raw: true })
  return [...new Set([serial.get('addedBy') as string | null, ...[...places, ...states].map((r) => (r as unknown as { userId: string }).userId)])].filter((id): id is string => !!id)
}

export function defineSerialJobs(queue: JobQueue, sequelize: Sequelize) {
  queue.every(SERIAL_JOB, EVERY)
  queue.define<{ serialId?: string }, { added?: number; errors?: string[] }>(SERIAL_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'check',
        async run(ctx) {
          const only = ctx.payload.serialId
          const due = only
            ? await Serial.findAll({ where: { id: only } })
            : await Serial.findAll({ where: { paused: false, [Op.or]: [{ nextCheckAt: null }, { nextCheckAt: { [Op.lte]: new Date() } }] }, order: [['nextCheckAt', 'ASC']], limit: 100 })
          const errors: string[] = []
          let total = 0
          let more = false
          for (const s of due) {
            if (ctx.signal.aborted) break
            const known = !!s.get('workId')
            try {
              const { added, waiting } = await checkSerial(sequelize, s.get('id') as string, ctx.signal)
              total += added
              more ||= waiting > 0
              await s.reload()
              // The chapters of a serial just followed are not news.
              if (added && known && s.get('workId')) {
                const title = (await Work.findByPk(s.get('workId') as string, { attributes: ['id', 'title'] }))?.get('title') as string
                await publish({ event: 'serial.new-chapters', title: say('New chapters'), body: say('{title}: {count} new', { title, count: added }), link: `#/work/${s.get('workId')}`, workId: s.get('workId') as string, userIds: await readersOf(s) })
              }
            } catch (err) {
              if (only) throw err
              errors.push(`${s.get('title')}: ${(err as Error).message}`)
            }
          }
          Object.assign(ctx.state, { added: total, errors })
          if (more && !only) ctx.runAgainIn(60_000)
          else if (more && only && !ctx.signal.aborted) await queue.enqueue(SERIAL_JOB, { serialId: only })
        }
      }
    ]
  })
}

export async function scheduleSerialChecks(queue: JobQueue) {
  await queue.schedule(SERIAL_JOB, 4 * 60_000)
}
