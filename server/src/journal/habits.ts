import { Op } from 'sequelize'
import { say } from '../i18n/index.js'
import type { JobQueue } from '../jobs/queue.js'
import { ReadingHabits, ReadingSession } from '../model/index.js'
import { publish } from '../notify/index.js'
import type { PluginHost } from '../plugins/host.js'
import { JournalInputError } from './service.js'
import { cleanZone, dayKey } from './stats.js'

/** When a person likes to be reminded to read, and the days that don't break a streak. Days run 0 to 6 from Sunday. */
export interface Habits {
  remindAt: string | null
  remindDays: number[]
  restDays: number[]
  tz: string
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
/** A reminder this late, after the server was off, is no use any more. */
const LATEST_MINUTES = 120
const bad = (m: string) => new JournalInputError(m)

const json = (row: ReadingHabits | null): Habits => ({
  remindAt: (row?.get('remindAt') as string | null) ?? null,
  remindDays: (row?.get('remindDays') as number[] | null) ?? EVERY_DAY,
  restDays: (row?.get('restDays') as number[] | null) ?? [],
  tz: (row?.get('tz') as string | null) ?? 'UTC'
})

export const habitsOf = async (userId: string) => json(await ReadingHabits.findByPk(userId))

function days(v: unknown, key: string): number[] {
  if (!Array.isArray(v) || v.some((d) => !EVERY_DAY.includes(d))) throw bad(`${key} must be a list of days, 0 to 6 from Sunday`)
  return [...new Set(v as number[])].sort()
}

export async function saveHabits(userId: string, input: unknown): Promise<Habits> {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const next = json(await ReadingHabits.findByPk(userId))
  if (raw.remindAt !== undefined) {
    if (raw.remindAt !== null && !(typeof raw.remindAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.remindAt))) throw bad('remindAt must be a time such as 20:30, or null')
    next.remindAt = raw.remindAt as string | null
  }
  if (raw.remindDays !== undefined) next.remindDays = days(raw.remindDays, 'remindDays')
  if (raw.restDays !== undefined) next.restDays = days(raw.restDays, 'restDays')
  if (raw.tz !== undefined) next.tz = cleanZone(raw.tz)
  const [row, created] = await ReadingHabits.findOrCreate({ where: { userId }, defaults: { userId, ...next } })
  if (!created) await row.update(next)
  return next
}

export const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay()

/** Sends the reminders that are due. Gives back how many went out. */
export async function remindReaders(now = new Date(), host?: PluginHost): Promise<number> {
  let sent = 0
  for (const row of await ReadingHabits.findAll({ where: { remindAt: { [Op.ne]: null } } })) {
    const { remindAt, remindDays, tz } = json(row)
    const userId = row.get('userId') as string
    const today = dayKey(now, tz)
    if (!remindDays.includes(weekday(today)) || row.get('remindedOn') === today) continue
    const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now).split(':').map(Number)
    const [dueH, dueM] = remindAt!.split(':').map(Number)
    const late = h * 60 + m - (dueH * 60 + dueM)
    if (late < 0 || late > LATEST_MINUTES) continue
    // Taken before it is sent, so two servers on one database don't both send it.
    const [mine] = await ReadingHabits.update({ remindedOn: today }, { where: { userId, remindedOn: { [Op.or]: [{ [Op.is]: null }, { [Op.ne]: today }] } } })
    if (!mine) continue
    const recent = await ReadingSession.findAll({ attributes: ['startedAt'], where: { userId, seconds: { [Op.gt]: 0 }, startedAt: { [Op.gte]: new Date(now.getTime() - 86_400_000) } } })
    if (recent.some((s) => dayKey(new Date(s.get('startedAt') as Date), tz) === today)) continue
    await publish({ event: 'reading.reminder', userIds: [userId], title: say('Time to read'), body: say('A few pages today?'), link: '#/' }, host)
    sent++
  }
  return sent
}

export const READING_REMINDER_JOB = 'reading.remind'

export function defineReadingReminders(queue: JobQueue, host: PluginHost | undefined) {
  queue.every(READING_REMINDER_JOB, 5 * 60_000)
  queue.define<Record<string, never>, { sent?: number }>(READING_REMINDER_JOB, {
    maxAttempts: 1,
    stages: [
      {
        name: 'remind',
        async run(ctx) {
          ctx.state.sent = await remindReaders(new Date(), host)
        }
      }
    ]
  })
}

export const scheduleReadingReminders = (queue: JobQueue) => queue.schedule(READING_REMINDER_JOB, 60_000)
