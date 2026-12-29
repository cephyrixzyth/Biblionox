import { guardedFetch } from './guard.js'

// What a site asks of programs that visit it by themselves (RFC 9309). Biblionox follows it
// wherever it fetches pages on a schedule.

export interface RobotRules {
  allowed(path: string): boolean
  /** Seconds the site asks to wait between visits. */
  delay: number | null
}

interface Group {
  agents: string[]
  rules: { allow: boolean; path: string }[]
  delay: number | null
}

const matches = (rule: string, path: string) => new RegExp(`^${rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\\\$$/, '$')}`).test(path)

export function parseRobots(text: string, agent = 'biblionox'): RobotRules {
  const groups: Group[] = []
  let current: Group | null = null
  let naming = false
  for (const line of text.split(/\r\n|\r|\n/).slice(0, 20_000)) {
    const m = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line)
    if (!m) continue
    const field = m[1].toLowerCase()
    const value = m[2].trim()
    if (field === 'user-agent') {
      if (!current || !naming) groups.push((current = { agents: [], rules: [], delay: null }))
      current.agents.push(value.toLowerCase())
      naming = true
      continue
    }
    naming = false
    if (!current) continue
    // An empty Disallow allows everything, which is what no rule does too.
    if ((field === 'allow' || field === 'disallow') && value && value.length < 500 && current.rules.length < 2000) current.rules.push({ allow: field === 'allow', path: value })
    if (field === 'crawl-delay' && Number(value) >= 0) current.delay = Number(value)
  }
  const named = groups.filter((g) => g.agents.some((a) => a !== '*' && a.length > 2 && agent.startsWith(a)))
  const mine = named.length ? named : groups.filter((g) => g.agents.includes('*'))
  const rules = mine.flatMap((g) => g.rules)
  return {
    // The longest rule that fits wins, and allowing wins a tie.
    allowed(path) {
      const fit = rules.filter((r) => matches(r.path, path)).sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow))[0]
      return fit ? fit.allow : true
    },
    delay: mine.map((g) => g.delay).find((d) => d !== null) ?? null
  }
}

const kept = new Map<string, { at: number; rules: RobotRules }>()
const NOTHING: RobotRules = { allowed: () => false, delay: null }
const ANYTHING: RobotRules = { allowed: () => true, delay: null }

/** A site's rules, kept for an hour. A site with none allows visits; one that is broken gets none for now. */
export async function robotsFor(url: string): Promise<RobotRules> {
  const { origin } = new URL(url)
  const known = kept.get(origin)
  if (known && Date.now() - known.at < 3_600_000) return known.rules
  let rules: RobotRules
  try {
    const res = await guardedFetch(`${origin}/robots.txt`, { headers: { 'User-Agent': 'Biblionox (self-hosted library)' }, signal: AbortSignal.timeout(15_000) })
    rules = res.ok ? parseRobots((await res.text()).slice(0, 512 * 1024)) : res.status >= 500 ? NOTHING : ANYTHING
  } catch {
    rules = NOTHING
  }
  if (kept.size > 500) kept.clear()
  kept.set(origin, { at: Date.now(), rules })
  return rules
}

/** For tests. */
export const forgetRobots = () => kept.clear()
