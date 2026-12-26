import { useCallback, useEffect, useRef, useState } from 'react'

/** The menu on a desktop: with labels, icons only, or put away for more room. Phones have a sheet instead. */
export type MenuMode = 'full' | 'icons' | 'hidden'

const KEY = 'biblionox.menu.mode'
const stored = (): MenuMode => {
  const saved = localStorage.getItem(KEY)
  return saved === 'icons' || saved === 'hidden' ? saved : 'full'
}

/** The menu's mode, remembered in this browser. Ctrl+\ switches the labels, Ctrl+Shift+\ hides the menu. */
export function useMenuMode(enabled: boolean) {
  const [mode, setMode] = useState<MenuMode>(stored)
  // What a hidden menu comes back as.
  const shown = useRef<MenuMode>(mode === 'icons' ? 'icons' : 'full')
  useEffect(() => {
    if (mode !== 'hidden') shown.current = mode
    localStorage.setItem(KEY, mode)
  }, [mode])
  const toggleLabels = useCallback(() => setMode((m) => (m === 'full' ? 'icons' : m === 'icons' ? 'full' : shown.current)), [])
  const toggleHidden = useCallback(() => setMode((m) => (m === 'hidden' ? shown.current : 'hidden')), [])
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      // By key position: with Shift held the key no longer types a backslash.
      if (e.code !== 'Backslash' || !(e.ctrlKey || e.metaKey) || e.altKey) return
      e.preventDefault()
      if (e.shiftKey) toggleHidden()
      else toggleLabels()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [enabled, toggleHidden, toggleLabels])
  return { mode, toggleLabels, toggleHidden }
}
