/**
 * Lists of names typed into one field. Commas separate them, as people expect, unless the text
 * has a semicolon: then semicolons do, so a name with a comma in it ("Le Guin, Ursula K.") can
 * be kept whole.
 */
export function splitNames(text: string): string[] {
  return text
    .split(text.includes(';') ? ';' : ',')
    .map((x) => x.trim())
    .filter(Boolean)
}

/** The text splitNames turns back into the same list. */
export function joinNames(names: readonly string[]): string {
  if (!names.some((n) => n.includes(','))) return names.join(', ')
  return names.length === 1 ? `${names[0]};` : names.join('; ')
}
