/** Helpers the built-in metadata and tracker plugins share. */

/** Lower case, no accents, punctuation or leading article, single spaces. */
export function norm(s: string | undefined | null): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/^(the|a|an) /, '')
    .trim()
}

/** Word overlap between two titles, 0 to 1 (Dice coefficient over words). */
export function similarity(a: string | undefined, b: string | undefined): number {
  const x = norm(a)
  const y = norm(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const wa = x.split(' ')
  const wb = new Set(y.split(' '))
  const shared = wa.filter((w) => wb.has(w)).length
  return (2 * shared) / (wa.length + wb.size)
}

/** True when any of the names matches the wanted author, ignoring order of first and last name. */
export function authorMatches(wanted: string | undefined, names: (string | undefined)[] | undefined): boolean {
  if (!wanted || !names?.length) return false
  const w = new Set(norm(wanted).split(' '))
  return names.some((n) => {
    const parts = norm(n).split(' ').filter(Boolean)
    return parts.length > 0 && parts.every((p) => w.has(p))
  })
}

/**
 * The usual confidence: 0.4 base, up to 0.4 for the title and 0.2 for the author. An exact id
 * (ISBN, ASIN, service id) is 1.
 */
export function score(query: { title?: string; author?: string }, title: string | undefined, authors: (string | undefined)[] | undefined): number {
  let c = 0.4
  if (query.title) c += 0.4 * similarity(query.title, title)
  else c += 0.2
  if (query.author) c += authorMatches(query.author, authors) ? 0.2 : 0
  else c += 0.1
  return Math.min(1, Math.round(c * 1000) / 1000)
}

/** Strips HTML tags and decodes the common entities, keeping paragraph breaks. */
export function plainText(html: string | undefined | null): string | undefined {
  if (!html) return undefined
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text || undefined
}

export const USER_AGENT = 'Biblionox (self-hosted library)'

export async function getJson<T>(url: string, init: RequestInit = {}, what = 'The service'): Promise<T> {
  // Its own time limit, well under the host's: a slow site fails this call, not every call the plugin has going.
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), ...init, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${what} answered ${res.status}`)
  return (await res.json()) as T
}
