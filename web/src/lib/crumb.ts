import { useEffect, useSyncExternalStore } from 'react'

// The open book, shelf or show names itself here, so the top bar can show where you are.
let title: string | null = null
const listeners = new Set<() => void>()

function set(next: string | null) {
  title = next
  listeners.forEach((l) => l())
}

/** Names the page for the top bar's trail, for as long as the page is open. */
export function useCrumb(name: string | null | undefined) {
  useEffect(() => {
    if (!name) return
    set(name)
    return () => set(null)
  }, [name])
}

export function useCrumbTitle(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => title
  )
}
