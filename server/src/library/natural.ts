const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/** Sorts names the way people number them: "2.mp3" before "10.mp3". Equal names keep a fixed order. */
export const byName = (a: string, b: string): number => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)

/** Sorts paths folder by folder, so "Disc 2/01.mp3" comes after everything in "Disc 1". */
export function byPath(a: string, b: string): number {
  const x = a.split(/[\\/]/)
  const y = b.split(/[\\/]/)
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const c = byName(x[i], y[i])
    if (c) return c
  }
  return x.length - y.length
}

const DISC = /^(.*?)[\s._-]*[([]?(?:^|(?<=[\s._([-]))(?:cd|dis[ck]|cassette)[\s._-]*(\d{1,3})[)\]]?$/i

/** The disc number in a folder name ("CD 2", "Disc 02", "Some Book - Disk 3"), with what comes before it. */
export function discOf(folder: string): { book: string; disc: number } | null {
  const m = DISC.exec(folder.trim())
  return m ? { book: m[1].replace(/[\s._([-]+$/, ''), disc: Number(m[2]) } : null
}
