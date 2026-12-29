import { useEffect, useRef } from 'react'
import { actionFor, readerPrefs, type ReaderAction } from '../lib/prefs'

export type ReaderHandlers = Partial<Record<ReaderAction, () => void>>

/** A box to tick needs only the space bar, so every other key still works the reader. */
const ticks = (t: EventTarget | null) => (t as HTMLElement | null)?.tagName === 'INPUT' && (t as HTMLInputElement).type === 'checkbox'

export const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null
  return !!el && !ticks(t) && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))
}

/**
 * Runs the reader action bound to a key, using the person's own bindings. Returns a listener for
 * documents inside the reader (book chapters are separate documents) as well as the page.
 */
export function useReaderKeys(handlers: ReaderHandlers): (e: KeyboardEvent) => void {
  const ref = useRef(handlers)
  ref.current = handlers
  const listener = useRef((e: KeyboardEvent) => {
    if (e.defaultPrevented || typing(e.target) || (e.key === ' ' && ticks(e.target))) return
    const action = actionFor(e, readerPrefs().keys)
    const run = action ? ref.current[action] : undefined
    if (!run) return
    e.preventDefault()
    run()
  }).current
  useEffect(() => {
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  }, [listener])
  return listener
}

export function toggleFullscreen(el: HTMLElement | null = document.documentElement) {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
  else void el?.requestFullscreen?.().catch(() => undefined)
}
