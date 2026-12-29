import type { ReadingSpeedInfo } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { rt } from '../lib/readingText'

/** How fast a person reads ebooks, once there are enough timed sittings to tell. */
export function ReadingSpeed() {
  const { client } = useApp()
  const [speed, setSpeed] = useState<ReadingSpeedInfo | null>(null)
  useEffect(() => void client.readingSpeed().then(setSpeed, () => undefined), [client])
  if (!speed?.wordsPerMinute || !speed.pagesPerHour) return null
  return (
    <section aria-labelledby="h-speed">
      <h2 id="h-speed">{rt('pace.title')}</h2>
      <p>
        <strong>{rt('pace.words', { count: speed.wordsPerMinute })}</strong> · {rt('pace.pages', { count: speed.pagesPerHour })}
      </p>
      <p className="muted small">{rt('pace.from', { hours: speed.hours })}</p>
    </section>
  )
}
