/** How names, titles and ISBNs are compared when looking for the same book, person or series. */

const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Title as compared: case, accents, punctuation, a leading article and edition labels don't count. */
export function titleKey(title: string): string {
  return fold(title)
    .replace(/\s*[([{][^)\]}]*\b(unabridged|abridged|audio ?book|e-?book|epub|kindle|retail|dramati[sz]ed|full cast|edition)\b[^)\]}]*[)\]}]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(the|a|an) /, '')
}

/** Person as compared: "Sanderson, Brandon" and "Brandon Sanderson" are the same. */
export function personKey(name: string): string {
  return fold(name)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .sort()
    .join(' ')
}

/** ISBN-10 and ISBN-13 of one book give the same key. */
export function isbnKey(raw: string | null | undefined): string | null {
  const s = (raw ?? '').toUpperCase().replace(/[^0-9X]/g, '')
  if (s.length === 13) return s
  if (s.length !== 10) return null
  const core = `978${s.slice(0, 9)}`
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 ? 3 : 1)
  return core + ((10 - (sum % 10)) % 10)
}

/**
 * The people named in one tag of an audio or Kindle file. Semicolons, slashes and ampersands
 * separate them, and so do commas, except in a lone "Le Guin, Ursula K.", which is one person
 * written surname first and is turned round.
 */
export function peopleIn(tag: string): string[] {
  const parts = (s: string, by: RegExp) => s.split(by).map((x) => x.trim()).filter(Boolean)
  const out: string[] = []
  const pieces = parts(tag, /\s*;\s*|\s*\/\s*|\s+&\s+/)
  for (const piece of pieces) {
    const names = parts(piece.replace(/,\s*(?=(?:Jr|Sr|II|III|IV|Ph\.?D|M\.?D)\b\.?)/g, ' '), /,/)
    const given = names[1]?.split(' ') ?? []
    // A one-word surname ("King, Stephen"), or given names that end in initials. Two full names are neither.
    const surnameFirst = names.length === 2 && (!names[0].includes(' ') || /^(\p{Lu}\.)+$/u.test(given.at(-1)!))
    out.push(...(surnameFirst ? [`${names[1]} ${names[0]}`] : names))
  }
  return [...new Set(out)]
}
