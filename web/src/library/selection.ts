import type { WorkSummary } from '@biblionox/api-client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PickState } from '../components/WorkCard'

/** The ids from one book to another in the list as shown, both included, starting at the first. */
export function rangeOf(shown: string[], from: string, to: string): string[] {
  const a = shown.indexOf(from)
  const b = shown.indexOf(to)
  if (a < 0 || b < 0) return [to]
  const slice = shown.slice(Math.min(a, b), Math.max(a, b) + 1)
  return a <= b ? slice : slice.reverse()
}

export interface Selection {
  selecting: boolean
  /** In the order chosen, which is the order series numbers follow. */
  ids: string[]
  start: () => void
  stop: () => void
  set: (ids: string[]) => void
  pick: (id: string) => PickState | undefined
}

/** Which books are picked on a list. A change of what is listed (`view`) empties it, so nothing unseen is acted on. */
export function useSelection(works: WorkSummary[], view: string): Selection {
  const [selecting, setSelecting] = useState(false)
  const [ids, setIds] = useState<string[]>([])
  const anchor = useRef<string | null>(null)

  const set = useCallback((next: string[]) => {
    anchor.current = null
    setIds(next)
  }, [])
  const stop = useCallback(() => {
    set([])
    setSelecting(false)
  }, [set])

  useEffect(() => set([]), [view, set])
  useEffect(() => {
    if (!selecting) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) stop()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selecting, stop])

  const toggle = (id: string, range: boolean) => {
    const from = anchor.current
    anchor.current = id
    setIds((old) => {
      if (range && from) {
        const have = new Set(old)
        return [...old, ...rangeOf(works.map((w) => w.id), from, id).filter((x) => !have.has(x))]
      }
      return old.includes(id) ? old.filter((x) => x !== id) : [...old, id]
    })
  }
  const order = new Map(ids.map((id, i) => [id, i + 1]))
  return {
    selecting,
    ids,
    start: () => setSelecting(true),
    stop,
    set,
    pick: (id) => (selecting ? { order: order.get(id) ?? 0, toggle: (range) => toggle(id, range) } : undefined)
  }
}
