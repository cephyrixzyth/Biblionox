import type { Notifier } from '@biblionox/sdk'
import type { JobQueue } from '../jobs/queue.js'
import { loansNeedingReminder } from '../library/loans.js'
import { Edition, Holding, Job, Work } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'

export const LOAN_REMINDER_JOB = 'loans.remind'
const DAY = 86_400_000

/**
 * "loans.remind": once a day, tells every enabled notifier about loans due within a day or
 * overdue. Each loan is reminded at most once a week. The job queues its own next run.
 */
export function defineLoanJobs(queue: JobQueue, host: PluginHost | undefined) {
  queue.define<Record<string, never>, { sent?: number }>(LOAN_REMINDER_JOB, {
    maxAttempts: 2,
    stages: [
      {
        name: 'notify',
        async run(ctx) {
          const notifiers = host ? await host.providers('notifier') : []
          const now = new Date()
          let sent = 0
          for (const loan of await loansNeedingReminder(now)) {
            const holding = await Holding.findByPk(loan.get('holdingId') as string, {
              include: [{ model: Edition, as: 'edition', include: [{ model: Work, as: 'work' }] }]
            })
            const title = ((holding?.get('edition') as Edition | undefined)?.get('work') as Work | undefined)?.get('title') ?? 'A book'
            const due = new Date(loan.get('dueAt') as Date)
            const overdue = due < now
            const message: Parameters<Notifier['notify']>[0] = {
              title: overdue ? 'Loan overdue' : 'Loan due soon',
              body: `${title} (lent to ${loan.get('borrower')}) ${overdue ? 'was' : 'is'} due ${due.toISOString().slice(0, 10)}.`,
              level: overdue ? 'warning' : 'info'
            }
            for (const id of notifiers) {
              try {
                await host!.invoke(id, 'notifier', 'notify', [message])
              } catch {
                // One failing notifier doesn't stop the others; the job log keeps the count.
              }
            }
            loan.set('remindedAt', now)
            await loan.save()
            sent++
          }
          ctx.state.sent = sent
          await queue.enqueue(LOAN_REMINDER_JOB, {}, { runAfter: new Date(now.getTime() + DAY) })
        }
      }
    ]
  })
}

/** Makes sure one reminder run is waiting; called at startup. */
export async function scheduleLoanReminders(queue: JobQueue) {
  const waiting = await Job.count({ where: { type: LOAN_REMINDER_JOB, status: ['queued', 'running', 'paused'] } })
  if (!waiting) await queue.enqueue(LOAN_REMINDER_JOB, {}, { runAfter: new Date(Date.now() + 60_000) })
}
