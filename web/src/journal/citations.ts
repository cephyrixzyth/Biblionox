import type { WorkDetail } from '@biblionox/api-client'

export interface Citable {
  title: string
  subtitle?: string | null
  authors: string[]
  year?: number | null
  publisher?: string | null
  isbn?: string | null
}

export const CITATION_STYLES = ['apa', 'mla', 'chicago', 'bibtex', 'ris'] as const
export type CitationStyle = (typeof CITATION_STYLES)[number]

/** The parts of a name: the last word is taken as the family name unless a comma says otherwise. */
function nameOf(name: string) {
  const [family, given] = name.split(',').map((s) => s.trim())
  if (given) return { family, given }
  const words = name.trim().split(/\s+/)
  return { family: words.at(-1) ?? '', given: words.slice(0, -1).join(' ') }
}
const inverted = (name: string) => {
  const { family, given } = nameOf(name)
  return given ? `${family}, ${given}` : family
}
const straight = (name: string) => {
  const { family, given } = nameOf(name)
  return [given, family].filter(Boolean).join(' ')
}
const sentence = (s: string) => (/[.?!]$/.test(s) ? s : `${s}.`)

function apaNames(authors: string[]) {
  const names = authors.map((a) => {
    const { family, given } = nameOf(a)
    const initials = given.split(/\s+/).filter(Boolean).map((g) => `${g[0].toUpperCase()}.`).join(' ')
    return initials ? `${family}, ${initials}` : family
  })
  return names.length > 1 ? `${names.slice(0, -1).join(', ')}, & ${names.at(-1)}` : names[0]
}

function mlaNames(authors: string[]) {
  if (authors.length > 2) return `${inverted(authors[0])}, et al.`
  return authors.length === 2 ? `${inverted(authors[0])}, and ${straight(authors[1])}` : inverted(authors[0])
}

const texSafe = (s: string) => s.replace(/\\/g, '\\textbackslash{}').replace(/([&%$#_])/g, '\\$1')
const plain = (s: string) => s.normalize('NFD').replace(/[^a-z0-9]/gi, '').toLowerCase()

/** One book, written the way each style asks. */
export function citations(book: Citable): Record<CitationStyle, string> {
  const { authors, year, publisher, isbn } = book
  const title = book.subtitle ? `${book.title}: ${book.subtitle}` : book.title
  const mla = [authors.length ? sentence(mlaNames(authors)) : '', sentence(title), publisher || year ? `${[publisher, year].filter(Boolean).join(', ')}.` : ''].filter(Boolean).join(' ')
  const apa = [authors.length ? `${sentence(apaNames(authors))} (${year ?? 'n.d.'}). ${sentence(title)}` : `${sentence(title)} (${year ?? 'n.d.'}).`, publisher ? sentence(publisher) : ''].filter(Boolean).join(' ')
  const key = `${plain(authors.length ? nameOf(authors[0]).family : '')}${year ?? ''}${plain(book.title.split(/\s+/)[0] ?? '')}` || 'book'
  const fields: [string, string | number | null | undefined][] = [
    ['title', texSafe(title)],
    ['author', texSafe(authors.map(inverted).join(' and '))],
    ['year', year],
    ['publisher', publisher && texSafe(publisher)],
    ['isbn', isbn]
  ]
  return {
    apa,
    mla,
    chicago: mla,
    bibtex: `@book{${key},\n${fields.filter(([, v]) => v).map(([k, v]) => `  ${k} = {${v}}`).join(',\n')}\n}`,
    ris: ['TY  - BOOK', `TI  - ${title}`, ...authors.map((a) => `AU  - ${inverted(a)}`), year && `PY  - ${year}`, publisher && `PB  - ${publisher}`, isbn && `SN  - ${isbn}`, 'ER  - '].filter(Boolean).join('\n')
  }
}

/** What a book here says about itself, from the first edition that says it. */
export function citable(work: WorkDetail): Citable {
  const first = <T,>(pick: (e: WorkDetail['editions'][number]) => T | null) => work.editions.map(pick).find(Boolean) ?? null
  return {
    title: work.title,
    subtitle: work.subtitle,
    authors: work.contributors.filter((c) => c.role === 'author' || c.role === 'writer').map((c) => c.name),
    year: first((e) => Number(e.releaseDate?.slice(0, 4)) || null),
    publisher: first((e) => e.publisher),
    isbn: first((e) => e.isbn)
  }
}
