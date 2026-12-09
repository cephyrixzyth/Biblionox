/** Reading chapter and issue numbers out of names, and writing them back for people. */

export interface ChapterNumber {
  number?: number
  /** How the number was written, without padding: "14", "14.5". */
  text?: string
  volume?: string
}

const NUM = String.raw`(\d+(?:[.,]\d+)?)`

/** Plain decimal text for a number: 14 stays "14", 14.5 stays "14.5", 7.10 becomes "7.1". */
export function numberText(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)))
}

const parseNum = (s: string) => Number(s.replace(',', '.'))

/**
 * Reads the chapter number and volume from a chapter name such as "Vol.2 Ch.14.5: The Bridge",
 * "Chapter 7", "#012" or "Episode 30". A number the source gives wins over the name.
 */
export function readChapterNumber(name: string, given?: number | null): ChapterNumber {
  const volume = new RegExp(String.raw`\b(?:vol(?:ume)?\.?|v)\s*${NUM}`, 'i').exec(name)?.[1]
  let number: number | undefined = given != null && Number.isFinite(given) && given >= 0 ? given : undefined
  if (number === undefined) {
    const patterns = [
      new RegExp(String.raw`\b(?:ch(?:apter)?|chap|ep(?:isode)?|issue|no)\.?\s*${NUM}`, 'i'),
      new RegExp(String.raw`#\s*${NUM}`),
      // A lone number after the volume, or the last number in the name.
      new RegExp(String.raw`(?:^|[\s_-])${NUM}(?=\s*(?:$|[:\-–(\[]))`)
    ]
    for (const re of patterns) {
      const m = re.exec(name.replace(new RegExp(String.raw`\b(?:vol(?:ume)?\.?|v)\s*${NUM}`, 'i'), ' '))
      if (m) {
        number = parseNum(m[1])
        break
      }
    }
  }
  return { number, text: number === undefined ? undefined : numberText(number), volume: volume ? numberText(parseNum(volume)) : undefined }
}

/** "Ch. 14.5", or the chapter's own name when it has no number. */
export function chapterLabel(c: { numberText?: string | null; name: string; volume?: string | null }): string {
  if (!c.numberText) return c.name
  return `${c.volume ? `Vol. ${c.volume} ` : ''}Ch. ${c.numberText}`
}

/** Zero-padded for file names so they sort: 7 becomes "007", 14.5 becomes "014.5". */
export function paddedNumber(text: string): string {
  const [whole, frac] = text.split('.')
  return `${whole.padStart(3, '0')}${frac ? `.${frac}` : ''}`
}

/**
 * A range of numbers a release covers, such as "v01-14", "#001-144", "Ch. 1-50" or "001 - 120".
 * Returns null for a single number.
 */
export function readRange(name: string): { from: number; to: number; volumes: boolean } | null {
  const m =
    new RegExp(String.raw`(?<![a-z0-9])(?:(v|vol\.?|volumes?)|(ch\.?|chapters?|c)|(#))\s*${NUM}\s*(?:-|–|to)\s*(?:v|vol\.?|ch\.?|c|#)?\s*${NUM}\b`, 'i').exec(name) ??
    new RegExp(String.raw`(?:^|\s)()()()(\d{2,4})\s*(?:-|–)\s*(\d{2,4})(?=\s|$|[(\[])`).exec(name)
  if (!m) return null
  const from = parseNum(m[4])
  const to = parseNum(m[5])
  // A year span such as 2012-2018 is not a range of issues.
  if (!m[1] && !m[2] && !m[3] && from >= 1900 && to <= 2100) return null
  if (!(to > from)) return null
  return { from, to, volumes: !!m[1] }
}
