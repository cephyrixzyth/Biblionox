import type { ReadingLimitNow } from '@biblionox/api-client'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { fa } from '../lib/familyText'
import { usePlayer } from '../player/Player'
import { href } from '../router'
import './family.css'

const ASK_EVERY = 60_000
const WARN_AT = 5

/** For a child with limits: a word when time runs short, and the book covered once it is up. */
export function LimitGate({ reading }: { reading: boolean }) {
  const { client, user } = useApp()
  const { playing, toggle } = usePlayer()
  const [now, setNow] = useState<ReadingLimitNow | null>(null)
  const way = useRef<HTMLAnchorElement>(null)
  const child = !!user.child
  useEffect(() => {
    if (!child) return
    // Without an answer the last one stands; the server keeps the files shut either way.
    const ask = () => void client.myLimits().then(setNow, () => undefined)
    ask()
    const timer = setInterval(ask, ASK_EVERY)
    return () => clearInterval(timer)
  }, [client, child, reading, playing])
  const stop = now?.stop ?? null
  useEffect(() => {
    if (stop && playing) toggle()
  }, [stop, playing])
  useEffect(() => {
    if (stop && reading) way.current?.focus()
  }, [stop, reading])
  if (!child || !now) return null
  const text = stop === 'bedtime' ? fa('gate.bedtime', { time: now.until ?? '' }) : fa('gate.time')
  if (stop && reading)
    return (
      <div className="limit-gate" role="alertdialog" aria-modal="true" aria-labelledby="limit-gate-text">
        <span className="limit-picture" aria-hidden="true">
          {stop === 'bedtime' ? '🌙' : '🌻'}
        </span>
        <p id="limit-gate-text">{text}</p>
        <a ref={way} className="button primary" href={href.home()}>
          {fa('gate.home')}
        </a>
      </div>
    )
  if (stop) return <p className="limit-note" role="status">{text}</p>
  if (now.minutesLeft !== null && now.minutesLeft <= WARN_AT && (reading || playing)) return <p className="limit-note" role="status">{fa('gate.left', { count: now.minutesLeft })}</p>
  return null
}
