import { useRef } from 'react'

/**
 * Adds the next page to a list, leaving out anything already in it: a second click on "Load
 * more" before the first answer asks for the same page twice.
 */
export function addPage<T extends { id: string }>(old: T[], next: T[]): T[] {
  const have = new Set(old.map((x) => x.id))
  return [...old, ...next.filter((x) => !have.has(x.id))]
}

/**
 * Tells whether the list on screen is still the one a page was asked for. `stillShowing(key)`
 * is false once the search or filter has changed, so a late page isn't added to another list.
 */
export function useShowing(key: string) {
  const now = useRef(key)
  now.current = key
  return (asked: string) => now.current === asked
}
