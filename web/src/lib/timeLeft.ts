import type { TimeEstimate } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { duration } from '../journal/format'

/** "About 3 h 10 min left", or nothing when a minute or less is left or nothing is known. */
export function timeLeftText(seconds: number | undefined | null): string | null {
  if (!seconds || !(seconds > 60)) return null
  // Past an hour, the odd minute would claim more than is known.
  const rounded = seconds > 3600 ? Math.round(seconds / 300) * 300 : seconds
  return t('timeLeft.about', { time: duration(rounded) })
}

/** The estimates for each copy of a book. Empty until they arrive, and if they can't be had. */
export function useEstimates(workId: string): Record<string, TimeEstimate> {
  const { client } = useApp()
  const [estimates, setEstimates] = useState<Record<string, TimeEstimate>>({})
  useEffect(() => {
    let live = true
    setEstimates({})
    // Offline, or an older server: the reader works the same without an estimate.
    void Promise.resolve()
      .then(() => client.timeLeft(workId))
      .then((r) => live && setEstimates(r.holdings ?? {}))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [client, workId])
  return estimates
}

/** Time left from where the reader is now. */
export function useTimeLeft(workId: string, holdingId: string, fraction: number | undefined): string | null {
  const estimate = useEstimates(workId)[holdingId]
  if (!estimate || fraction === undefined) return null
  return timeLeftText(estimate.secondsForBook * (1 - fraction))
}
