/** The letter a name files under: A to Z whatever its accents, and # for anything else. */
export function letterOf(name: string | null | undefined): string {
  const first = (name ?? '').trim().normalize('NFKD').charAt(0).toUpperCase()
  return first >= 'A' && first <= 'Z' ? first : '#'
}

/**
 * Where each letter starts in a list that is already in order. It goes by the list itself, so it
 * agrees with however the database sorts, accents and lower case included.
 */
export function letterStarts(names: (string | null | undefined)[]): { letter: string; offset: number }[] {
  const starts = new Map<string, number>()
  names.forEach((name, offset) => {
    const letter = letterOf(name)
    if (!starts.has(letter)) starts.set(letter, offset)
  })
  return [...starts].map(([letter, offset]) => ({ letter, offset }))
}
