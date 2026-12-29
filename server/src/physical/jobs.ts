import type { JobQueue } from '../jobs/queue.js'
import { publish } from '../notify/index.js'
import { remindLibraryBooks } from '../library/library-books.js'
import { loansNeedingReminder } from '../library/loans.js'
import { Edition, Holding, Work } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'
import { say, type Text } from '../i18n/index.js'

export const LOAN_REMINDER_JOB = 'loans.remind'
const DAY = 86_400_000

/**
 * "loans.remind": once a day, tells admins (and plugin notifiers) about loans due within a day or
 * overdue, and people about books they borrowed elsewhere. Each loan is reminded at most once a week. The queue lines up the next run.
 */
export function defineLoanJobs(queue: JobQueue, host: PluginHost | undefined) {
  queue.every(LOAN_REMINDER_JOB, DAY)
  queue.define<Record<string, never>, { sent?: number }>(LOAN_REMINDER_JOB, {
    maxAttempts: 2,
    stages: [
      {
        name: 'notify',
        async run(ctx) {
          const now = new Date()
          let sent = 0
          for (const loan of await loansNeedingReminder(now)) {
            const holding = await Holding.findByPk(loan.get('holdingId') as string, {
              include: [{ model: Edition, as: 'edition', include: [{ model: Work, as: 'work' }] }]
            })
            const title = ((holding?.get('edition') as Edition | undefined)?.get('work') as Work | undefined)?.get('title') ?? say('A book')
            const due = new Date(loan.get('dueAt') as Date)
            const overdue = due < now
            await publish(
              {
                event: 'loan.due',
                title: overdue ? say('Loan overdue') : say('Loan due soon'),
                body: say(overdue ? '{title} (lent to {borrower}) was due {date}.' : '{title} (lent to {borrower}) is due {date}.', { title: title as Text, borrower: String(loan.get('borrower')), date: due.toISOString().slice(0, 10) }),
                level: overdue ? 'warning' : 'info',
                link: '#/physical'
              },
              host
            )
            loan.set('remindedAt', now)
            await loan.save()
            sent++
          }
          ctx.state.sent = sent + (await remindLibraryBooks(now))
        }
      }
    ]
  })
}

/** Makes sure one reminder run is waiting; called at startup. */
export async function scheduleLoanReminders(queue: JobQueue) {
  await queue.schedule(LOAN_REMINDER_JOB, 60_000)
}
