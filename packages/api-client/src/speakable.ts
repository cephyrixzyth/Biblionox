/** Words a voice needs for things that are written as signs, by language. */
export interface SpokenWords {
  and: string
  at: string
  dot: string
  number: string
  section: string
  /** Said instead of a table with no caption. */
  table: string
  /** Said before a table's caption. */
  tableNamed: string
  /** Said before what a picture shows. */
  picture: string
}

const WORDS: Record<string, SpokenWords> = {
  en: { and: 'and', at: 'at', dot: 'dot', number: 'number', section: 'section', table: 'A table is left out.', tableNamed: 'Table', picture: 'Picture' },
  es: { and: 'y', at: 'arroba', dot: 'punto', number: 'número', section: 'sección', table: 'Aquí se omite una tabla.', tableNamed: 'Tabla', picture: 'Imagen' },
  fr: { and: 'et', at: 'arobase', dot: 'point', number: 'numéro', section: 'section', table: 'Un tableau est omis.', tableNamed: 'Tableau', picture: 'Image' },
  de: { and: 'und', at: 'at', dot: 'Punkt', number: 'Nummer', section: 'Abschnitt', table: 'Eine Tabelle wird ausgelassen.', tableNamed: 'Tabelle', picture: 'Bild' },
  it: { and: 'e', at: 'chiocciola', dot: 'punto', number: 'numero', section: 'sezione', table: 'Una tabella è omessa.', tableNamed: 'Tabella', picture: 'Immagine' },
  pt: { and: 'e', at: 'arroba', dot: 'ponto', number: 'número', section: 'secção', table: 'Uma tabela é omitida.', tableNamed: 'Tabela', picture: 'Imagem' }
}

/** Null for a language we have no words for: signs are then left to the voice. */
export const spokenWords = (language: string | null | undefined): SpokenWords | null => WORDS[(language ?? '').toLowerCase().split(/[-_]/)[0]] ?? null

/**
 * Text as a voice should be given it: reference markers gone, web addresses cut to the site's name,
 * ornaments dropped and common signs said as words. For speaking only; the book is not changed.
 */
export function speakable(text: string, language: string | null | undefined): string {
  const words = spokenWords(language)
  let out = text
    // Reference markers: [3], [1, 2], [4–6]. Years in brackets have four digits and stay.
    .replace(/[ \t]*\[\s*\d{1,3}(?:\s*[,;–-]\s*\d{1,3})*\s*\]/g, '')
    // Raised note numbers after a word or a full stop; "cm²" keeps its square.
    .replace(/(?<=\p{L}{3}|[.,;:!?”"’)])[⁰¹²³⁴-⁹]+(?![\p{L}\p{N}])/gu, '')
    .replace(/(?<=[\p{L}\p{N}.,;:!?”"’)])[*†‡]+(?![\p{L}\p{N}])/gu, '')
    // Scene breaks and ruled lines, which a voice would spell out.
    .replace(/^[ \t]*(?:[*⁂◆◇❖][ \t]*)+$|^[ \t]*(?:[•·~#—–\-_=][ \t]*){2,}$/gmu, '')
  if (words) {
    out = out.replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (address) => address.replace('@', ` ${words.at} `).replace(/\./g, ` ${words.dot} `))
  }
  out = out.replace(/\b(?:https?:\/\/|www\.)[^\s<>"“”]+/gi, (url) => {
    const after = /[.,;:!?)\]'’]+$/.exec(url)?.[0] ?? ''
    const site = url.slice(0, url.length - after.length).replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[/?#:]/)[0]
    return site + after
  })
  if (words) {
    out = out
      .replace(/(?<=\s)&(?=\s)/g, words.and)
      .replace(/§+[ \t]*(?=\d)/g, `${words.section} `)
      .replace(/(?<![\p{L}\p{N}&])#(?=\d)/gu, `${words.number} `)
  }
  return (
    out
      // Stars and underscores left over from emphasis typed as plain text.
      .replace(/(?<![\p{L}\p{N}])[*_]{1,3}(?=\p{L})|(?<=[\p{L}\p{N}.!?])[*_]{1,3}(?![\p{L}\p{N}])/gu, '')
      .split('\n')
      .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
  )
}

/** "Say this as that", as a person wrote it. */
export interface PronunciationRule {
  term: string
  say: string
}

// Writing that runs words together has no edges to look for.
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u

/**
 * Puts each person's pronunciations into text about to be spoken: whole words, whatever their
 * case, the longest first. One pass, so what one rule says is never changed by another.
 */
export function applyPronunciations(text: string, rules: PronunciationRule[]): string {
  if (!rules.length) return text
  const by = new Map(rules.map((r) => [r.term.toLowerCase(), r.say]))
  const patterns = [...by.keys()]
    .sort((a, b) => b.length - a.length)
    .map((term) => {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const before = /^[\p{L}\p{N}]/u.test(term) && !UNSPACED.test(term[0]) ? '(?<![\\p{L}\\p{N}])' : ''
      const after = /[\p{L}\p{N}]$/u.test(term) && !UNSPACED.test(term.at(-1)!) ? '(?![\\p{L}\\p{N}])' : ''
      return before + escaped + after
    })
  return text.replace(new RegExp(patterns.join('|'), 'giu'), (found) => by.get(found.toLowerCase()) ?? found)
}
