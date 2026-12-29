import { useEffect, useState } from 'react'

/** The time, looked at again every so often and when the app comes back into view. */
export function useNow(on: boolean, every = 30_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!on) return
    const look = () => setNow(new Date())
    look()
    const timer = setInterval(look, every)
    document.addEventListener('visibilitychange', look)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', look)
    }
  }, [on, every])
  return now
}
