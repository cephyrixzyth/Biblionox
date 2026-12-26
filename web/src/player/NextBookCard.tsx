import { NEXT_BOOK_COUNTDOWN, type NextInSeries } from '@biblionox/api-client'
import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import './next-book.css'

/**
 * Shown when an audiobook ends and its series has another: play it now, or leave it. With the
 * countdown on, it starts by itself unless someone says no.
 */
export function NextBookCard({ next, countdown, onPlay, onDismiss }: { next: NextInSeries; countdown: boolean; onPlay: () => void; onDismiss: () => void }) {
  const [left, setLeft] = useState(NEXT_BOOK_COUNTDOWN)
  const play = useRef(onPlay)
  play.current = onPlay
  useEffect(() => {
    if (!countdown) return
    const until = Date.now() + NEXT_BOOK_COUNTDOWN * 1000
    const id = setInterval(() => {
      const s = Math.max(0, Math.ceil((until - Date.now()) / 1000))
      setLeft(s)
      if (s > 0) return
      clearInterval(id)
      play.current()
    }, 250)
    return () => clearInterval(id)
  }, [countdown, next.workId])
  return (
    <div className="next-book" role="region" aria-label={t('player.nextInSeries', { series: next.seriesName })}>
      <p role="status">
        <span className="muted">{t('player.nextInSeries', { series: next.seriesName })}</span> <strong>{next.work.title}</strong> <span className="muted">{t('player.nextNumber', { position: next.position })}</span>
        {countdown && <span className="sr-only"> {t('player.startsIn', { seconds: NEXT_BOOK_COUNTDOWN })}</span>}
      </p>
      {countdown && (
        // Read out once above; a number changing every second would talk over everything.
        <span className="next-book-count" aria-hidden="true">
          {t('player.startsIn', { seconds: left })}
        </span>
      )}
      <button type="button" onClick={onPlay}>
        {t('player.playNow')}
      </button>
      <button type="button" onClick={onDismiss}>
        {t('player.notNow')}
      </button>
    </div>
  )
}
