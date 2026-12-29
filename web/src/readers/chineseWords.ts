import { Converter } from 'opencc-js'
import type { ChineseConverter, ChineseTarget } from './chinese'

type Change = (text: string) => string
type Place = 'cn' | 'tw' | 'hk' | 't'

const made = new Map<string, Change>()
function change(from: Place, to: Place): Change {
  const key = `${from}>${to}`
  let f = made.get(key)
  if (!f) made.set(key, (f = Converter({ from, to })))
  return f
}

const simplify: Change = (s) => change('hk', 'cn')(change('tw', 'cn')(s))
const FROM_SIMPLIFIED: Record<Exclude<ChineseTarget, 'simplified'>, Change> = {
  traditional: (s) => change('cn', 't')(s),
  taiwan: (s) => change('cn', 'tw')(s),
  hongkong: (s) => change('cn', 'hk')(s)
}
/** Text that is traditional already only changes to the forms of the place. */
const FROM_TRADITIONAL: Record<Exclude<ChineseTarget, 'simplified'>, Change> = {
  traditional: (s) => s,
  taiwan: (s) => change('hk', 'tw')(s),
  hongkong: (s) => change('tw', 'hk')(s)
}

const differs = (a: string, b: string) => {
  let n = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++
  return n
}
const SAMPLE = 20_000

/** Whether more of it would change on becoming simplified than on becoming traditional. */
const traditional = (text: string) => differs(text, simplify(text)) > differs(text, change('cn', 't')(text))

/** A few rare characters take more room than the one they replace; those are left as they are. */
export function sameLength(text: string, f: Change): string {
  const out = f(text)
  if (out.length === text.length) return out
  return Array.from(text, (c) => {
    const to = f(c)
    return to.length === c.length ? to : c
  }).join('')
}

export function chineseConverter(target: ChineseTarget): ChineseConverter {
  if (target === 'simplified') return (pieces) => pieces.map((p) => sameLength(p, simplify))
  return (pieces) => {
    const f = (traditional(pieces.join('').slice(0, SAMPLE)) ? FROM_TRADITIONAL : FROM_SIMPLIFIED)[target]
    return pieces.map((p) => sameLength(p, f))
  }
}
