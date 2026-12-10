import { useCallback, useEffect, useRef, useState } from 'react'

/** Runs a loader, keeps its result, and lets the screen reload it. */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const run = useRef(0)
  const reload = useCallback(() => {
    const id = ++run.current
    setLoading(true)
    load()
      .then((d) => {
        if (id !== run.current) return
        setData(d)
        setError(null)
      })
      .catch((e: Error) => id === run.current && setError(e.message))
      .finally(() => id === run.current && setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(reload, [reload])
  return { data, error, loading, reload }
}
