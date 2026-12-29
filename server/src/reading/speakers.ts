import type { Chapter } from './epub-text.js'

/**
 * Who says what in a story, told by its quotation marks (or the dashes of Spanish and French) and
 * by the words around them: "said Ann" names a speaker, and lines without a name take turns between
 * the two who are talking. It is a good guess and not more; what can't be told is left as "someone".
 */
export interface Part {
  text: string
  /** Undefined: told by the narrator. Null: said by someone, but not clear who. */
  speaker?: string | null
}

export interface Script {
  /** For each chapter, the parts of each line of its text. */
  chapters: Part[][][]
  /** Who speaks, the most talkative first. */
  people: { name: string; lines: number }[]
}

const VERBS = (
  'said says asked asks replied answered cried shouted whispered muttered added called continued exclaimed murmured snapped laughed sighed began agreed admitted insisted demanded repeated remarked observed returned yelled growled suggested explained declared responded inquired enquired warned screamed hissed groaned stammered mumbled announced protested interrupted offered pleaded ' +
  'dijo preguntó respondió contestó exclamó susurró murmuró gritó añadió replicó insistió explicó repitió continuó ordenó admitió ' +
  "dit demanda répondit répliqua murmura cria ajouta reprit fit chuchota expliqua continua déclara s'écria s’écria " +
  'sagte fragte antwortete rief flüsterte murmelte erwiderte meinte schrie erklärte ' +
  'disse chiese rispose esclamò sussurrò mormorò gridò aggiunse replicò spiegò ' +
  'perguntou respondeu exclamou sussurrou murmurou gritou acrescentou explicou'
)
  .split(' ')
  .join('|')
const TITLE = "(?:(?:Mr|Mrs|Ms|Miss|Dr|Sir|Lady|Lord|Captain|Professor|Uncle|Aunt|Señor|Señora|Don|Doña|Monsieur|Madame|Herr|Frau|Signor|Signora|Dom|Dona)\\.?\\s+)?"
const NAME = `(${TITLE}\\p{Lu}[\\p{L}'’-]+(?:\\s+\\p{Lu}[\\p{L}'’-]+){0,2})`
const END = '(?![\\p{L}])'
const AFTER = [new RegExp(`^[\\s,.–—-]*(?:${VERBS})${END}\\s+${NAME}`, 'u'), new RegExp(`^[\\s,.–—-]*${NAME}\\s+(?:\\p{Ll}+ly\\s+)?(?:${VERBS})${END}`, 'u')]
const BEFORE = [new RegExp(`${NAME}\\s+(?:\\p{Ll}+ly\\s+)?(?:${VERBS})${END}[^.!?]*[,:]\\s*$`, 'u'), new RegExp(`(?:${VERBS})${END}\\s+${NAME}[^.!?]*[,:]\\s*$`, 'u')]
/** "Hello, dit Marie.": a line begun with a dash can have its speaker in the middle. */
const INSIDE = new RegExp(`[,!?…]\\s*(?:${VERBS})${END}\\s+${NAME}`, 'u')

/** Words with a capital that are not names. */
const NOT_NAMES = new Set(
  'I He She They We You It The A An Then And But So When As If That This There His Her Their My Our No Yes Someone Everyone Nobody Él Ella Ellos Ellas Yo Nosotros El La Los Las Un Una Entonces Il Elle Ils Elles Je Nous Le Les On Er Sie Ich Wir Es Der Die Das Io Lui Lei Loro Noi Ele Ela Eles Eu O Os As'.split(' ')
)
const named = (m: RegExpExecArray | null): string | null => (m && !NOT_NAMES.has(m[1].split(/\s/)[0]) ? m[1].replace(/\s+/g, ' ').replace(/['’]s$/, '') : null)
const firstNamed = (rules: RegExp[], text: string) => {
  for (const r of rules) {
    const name = named(r.exec(text))
    if (name) return name
  }
  return null
}

interface Bit {
  text: string
  said: boolean
}

const CLOSING: Record<string, string> = { '“': '”', '«': '»', '„': '“”', '"': '"', '‘': '’' }
const letter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c)

/** A line cut where someone starts and stops speaking. `open`: the speech runs on into the next paragraph. */
export function cutLine(line: string): { bits: Bit[]; open: boolean } {
  if (/^[—–]\s*\S/.test(line)) {
    const bits = line
      .slice(1)
      .split(/\s*[—–]\s*/)
      .map((text, i) => ({ text: text.trim(), said: i % 2 === 0 }))
    return { bits: bits.filter((b) => b.text), open: false }
  }
  // Quotes within quotes belong to the outer ones; an apostrophe is only looked at when there are no others.
  const opening = /[“«„"]/.test(line) ? /[“«„"]/ : /‘/
  const bits: Bit[] = []
  let told = ''
  let i = 0
  let open = false
  while (i < line.length) {
    const c = line[i]
    if (!opening.test(c) || letter(line[i - 1])) {
      told += c
      i++
      continue
    }
    let end = i + 1
    while (end < line.length && !(CLOSING[c].includes(line[end]) && !(c === '‘' && letter(line[end + 1])))) end++
    const closed = end < line.length
    const words = line.slice(i, end + 1)
    const inside = line.slice(i + 1, end).trim()
    const rest = line.slice(end + 1)
    // Words only picked out, like a nickname, are no speech.
    const speech = /[.,!?…—–-]$/.test(inside) || !told.trim() && !bits.length || /[,:]\s*$/.test(told) || !!firstNamed(AFTER, rest)
    if (inside && speech) {
      if (told.trim()) bits.push({ text: told.trim(), said: false })
      told = ''
      bits.push({ text: words.trim(), said: true })
      open = !closed
    } else told += words
    i = end + 1
  }
  if (told.trim()) bits.push({ text: told.trim(), said: false })
  return { bits, open }
}

/** The speaker each spoken part of a line names itself. */
function claims(bits: Bit[]): (string | null)[] {
  return bits.map((b, i) => {
    if (!b.said) return null
    const after = bits[i + 1]
    const before = bits[i - 1]
    return (after && !after.said && firstNamed(AFTER, after.text)) || (before && !before.said && firstNamed(BEFORE, before.text)) || (/^[^“«„"‘]/.test(b.text) && named(INSIDE.exec(b.text))) || null
  })
}

/** "Ann" is "Ann Vale" when only one longer name has it. */
function fullNames(names: string[]): Map<string, string> {
  const all = [...new Set(names)]
  return new Map(
    all.map((name) => {
      if (name.includes(' ')) return [name, name]
      const longer = all.filter((n) => n !== name && n.split(' ').includes(name))
      return [name, longer.length === 1 ? longer[0] : name]
    })
  )
}

/** After this many lines without a word said, a conversation is over. */
const QUIET = 2

export function scriptOf(chapters: Pick<Chapter, 'text' | 'headings'>[]): Script {
  const cut = chapters.map((c) => {
    const headings = new Set(c.headings)
    return c.text.split('\n').map((line) => {
      const { bits, open } = headings.has(line) ? { bits: [{ text: line, said: false }], open: false } : cutLine(line)
      return { bits, open, claims: claims(bits) }
    })
  })
  const full = fullNames(cut.flat().flatMap((l) => l.claims.filter((n): n is string => !!n)))
  const looks = [...full].map(([name, whole]) => ({ whole, re: new RegExp(`(?<!\\p{L})${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\p{L})`, 'u') }))
  /** A known name in what is told beside the words: “Go.” Ann shut the door. */
  const beside = (bits: Bit[]) => {
    const told = bits.filter((b) => !b.said).map((b) => b.text).join(' ')
    if (!told) return null
    const found = looks.filter((l) => l.re.test(told)).map((l) => l.whole)
    return new Set(found).size === 1 ? found[0] : null
  }

  const count = new Map<string, number>()
  const script = cut.map((lines) => {
    let last: string | null = null
    let other: string | null = null
    let quiet = 0
    let runsOn = false
    return lines.map(({ bits, open, claims }): Part[] => {
      if (!bits.some((b) => b.said)) {
        if (++quiet > QUIET) last = other = null
        runsOn = false
        return bits.map((b) => ({ text: b.text }))
      }
      quiet = 0
      const own = claims.find(Boolean)
      const speaker: string | null = own ? full.get(own)! : runsOn ? last : (beside(bits) ?? other)
      if (speaker !== last || speaker === null) {
        other = last
        last = speaker
      }
      runsOn = open
      if (speaker) count.set(speaker, (count.get(speaker) ?? 0) + 1)
      return bits.map((b, i) => (b.said ? { text: b.text, speaker: claims[i] ? full.get(claims[i]!)! : speaker } : { text: b.text }))
    })
  })
  const people = [...count].map(([name, lines]) => ({ name, lines })).sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name))
  return { chapters: script, people }
}
