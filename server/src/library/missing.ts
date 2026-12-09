import { Work } from '../model/index.js'

export const MISSING_CHECKS_BEFORE_DELETE = 2
export const MISSING_MIN_AGE_MS = 12 * 60 * 60 * 1000

/**
 * Called when a provider no longer lists a work. The work is only deleted after it has been
 * missing on two checks at least 12 hours apart, so one bad provider response loses nothing.
 * Returns true when the work was deleted.
 */
export async function markMissing(workId: string, now = new Date()): Promise<boolean> {
  const work = await Work.findByPk(workId)
  if (!work) return false
  const since = work.get('missingSince') as Date | null
  if (!since) {
    work.set({ missingSince: now, missingChecks: 1 })
    await work.save()
    return false
  }
  const checks = (work.get('missingChecks') as number) + 1
  if (checks >= MISSING_CHECKS_BEFORE_DELETE && now.getTime() - new Date(since).getTime() >= MISSING_MIN_AGE_MS) {
    await work.destroy()
    return true
  }
  work.set({ missingChecks: checks })
  await work.save()
  return false
}

export async function markPresent(workId: string) {
  await Work.update({ missingSince: null, missingChecks: 0 }, { where: { id: workId } })
}
