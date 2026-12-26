import type { TimeToReadBook } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { Cover } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { duration } from '../journal/format'
import { href } from '../router'
import './timeToRead.css'

const CHOICES = [15, 30, 45, 60, 90, 120]
const KEY = 'biblionox.timeToRead'
const SHOWN = 6

/** What a sitting of this many minutes gets through: the books it would finish first, then the rest by how far it takes them. */
export function fitBooks(books: TimeToReadBook[], minutes: number) {
  const seconds = minutes * 60
  const fits = books.map((b) => ({
    book: b,
    finishes: b.secondsLeft <= seconds,
    /** Share of the book, in whole percent, that the time covers. */
    gain: Math.round((seconds / b.secondsForBook) * 100)
  }))
  return fits.sort((a, b) => Number(b.finishes) - Number(a.finishes) || (a.finishes ? a.book.secondsLeft - b.book.secondsLeft : b.gain - a.gain))
}

function saved() {
  const n = Number(localStorage.getItem(KEY))
  return CHOICES.includes(n) ? n : 30
}

/** A Home row: pick how long you have, and see what you could finish or how far you would get. */
export function TimeToRead({ title }: { title: string }) {
  const { client } = useApp()
  const [books, setBooks] = useState<TimeToReadBook[] | null>(null)
  const [minutes, setMinutes] = useState(saved)

  useEffect(() => {
    let live = true
    client.timeToRead().then(
      (r) => live && setBooks(r.books),
      () => live && setBooks([])
    )
    return () => {
      live = false
    }
  }, [client])

  // With nothing to estimate from, the row stays out of the way like any empty one.
  if (!books?.length) return null

  return (
    <section aria-labelledby="h-time-to-read" className="home-row">
      <h2 id="h-time-to-read">{title}</h2>
      <div className="time-choices" role="group" aria-label={t('timeToRead.have')}>
        {CHOICES.map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={m === minutes}
            onClick={() => {
              localStorage.setItem(KEY, String(m))
              setMinutes(m)
            }}
          >
            {duration(m * 60)}
          </button>
        ))}
      </div>
      <ul className="time-books" aria-live="polite">
        {fitBooks(books, minutes)
          .slice(0, SHOWN)
          .map(({ book, finishes, gain }) => (
            <li key={book.holdingId}>
              <a href={book.format === 'audiobook' ? href.work(book.workId) : href.read(book.workId, book.holdingId)}>
                <Cover work={book.work} size="sm" />
                <span>
                  <strong>{book.work.title}</strong>
                  <span className={finishes ? 'time-finish' : 'muted'}>
                    {finishes
                      ? t('timeToRead.finish', { time: duration(book.secondsLeft) })
                      : // Under one percent says nothing, so the time still needed is given instead.
                        gain < 1
                        ? t('timeLeft.about', { time: duration(book.secondsLeft) })
                        : t('timeToRead.gain', { gain: String(gain), to: String(Math.min(99, Math.round(book.fraction * 100) + gain)) })}
                  </span>
                </span>
              </a>
            </li>
          ))}
      </ul>
    </section>
  )
}
