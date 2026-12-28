import { useEffect } from 'react'

/** Keeps the screen from switching off while a book is open, where the browser can. */
export function useKeepAwake(on: boolean) {
  useEffect(() => {
    if (!on || !navigator.wakeLock) return
    let closed = false
    let lock: WakeLockSentinel | null = null
    const ask = () => {
      if (document.hidden) return
      navigator.wakeLock.request('screen').then(
        (got) => {
          if (closed) return void got.release()
          const before = lock
          lock = got
          void before?.release()
        },
        () => undefined // Refused, on a low battery say: the screen then switches off as usual.
      )
    }
    ask()
    document.addEventListener('visibilitychange', ask)
    return () => {
      closed = true
      document.removeEventListener('visibilitychange', ask)
      void lock?.release()
    }
  }, [on])
}
