import { useEffect, useState } from 'react'
import { useReaderPrefs } from '../lib/prefs'

/** The time of day in the reader's bar, for reading full screen. */
export function ReaderClock() {
  const { clock } = useReaderPrefs()
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!clock) return
    setNow(new Date())
    const timer = setInterval(() => setNow(new Date()), 5000)
    return () => clearInterval(timer)
  }, [clock])
  if (!clock) return null
  return (
    <time className="reader-clock" role="time">
      {now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
    </time>
  )
}
