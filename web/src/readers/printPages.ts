export interface PrintPage {
  label: string
  href: string
}

/** The place of a printed page. A number the book leaves out gives the page before it. */
export function findPage(pages: PrintPage[], wanted: string): PrintPage | null {
  const label = wanted.trim().toLowerCase()
  if (!label) return null
  const same = pages.find((p) => p.label.trim().toLowerCase() === label)
  if (same || !/^\d+$/.test(label)) return same ?? null
  let before: PrintPage | null = null
  for (const p of pages) if (/^\d+$/.test(p.label.trim()) && Number(p.label) <= Number(label) && (!before || Number(p.label) >= Number(before.label))) before = p
  return before
}
