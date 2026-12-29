import { useEffect, useState } from 'react'

export type Route =
  | { name: 'home' }
  | { name: 'library'; id?: string; query?: string }
  | { name: 'work'; id: string }
  | { name: 'read'; workId: string; holdingId: string; readAlong?: boolean; list?: string; setlist?: string; end?: boolean; on?: boolean; find?: string; at?: string; mark?: string; markId?: string }
  | { name: 'side'; first: { workId: string; holdingId: string }; second: { workId: string; holdingId: string } | null }
  | { name: 'search'; q: string }
  | { name: 'person'; kind: 'series' | 'authors'; id: string }
  | { name: 'shelf'; id: string }
  | { name: 'playlist'; id: string }
  | { name: 'podcast'; id: string }
  | { name: 'year'; year: number }
  | { name: 'month'; month: string }
  | { name: 'connect'; ticket: string }
  | { name: 'link'; kind: 'reset' | 'invite'; code: string }
  | { name: 'shared'; token: string }
  | { name: 'session'; id: string }
  | { name: 'together'; code: string }
  | { name: 'start'; workId: string; holdingId: string }
  | { name: 'page'; page: string }

/** A typed or pasted address can hold a stray "%"; that part is then taken as it is written. */
function decode(part: string) {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

export function parseRoute(hash: string): Route {
  let path = hash.replace(/^#\/?/, '')
  // The Library page keeps its filters after a "?"; they are not part of the path.
  let query: string | undefined
  if (/^library(?=[/?]|$)/.test(path) && path.includes('?')) {
    query = path.slice(path.indexOf('?') + 1)
    path = path.slice(0, path.indexOf('?'))
  }
  const parts = path.split('/').filter(Boolean).map(decode)
  switch (parts[0]) {
    case undefined:
    case '':
    case 'home':
      return { name: 'home' }
    case 'library':
      return { name: 'library', id: parts[1], ...(query ? { query } : {}) }
    case 'work':
      return parts[1] ? { name: 'work', id: parts[1] } : { name: 'home' }
    case 'shared':
      return parts[1] ? { name: 'shared', token: parts[1] } : { name: 'home' }
    case 'playlists':
      return parts[1] ? { name: 'playlist', id: parts[1] } : { name: 'page', page: 'playlists' }
    case 'read':
      if (!parts[1] || !parts[2]) return { name: 'home' }
      // read/<work>/<holding>/find/<words>[/<section>]: opens at a search hit and shows the matches.
      if (parts[3] === 'find' && parts[4]) return { name: 'read', workId: parts[1], holdingId: parts[2], find: parts[4], ...(parts[5] ? { at: parts[5] } : {}) }
      // read/<work>/<holding>/mark/<place>[/<mark>]: opens at a highlight, note or drawing.
      if (parts[3] === 'mark' && parts[4]) return { name: 'read', workId: parts[1], holdingId: parts[2], mark: parts[4], ...(parts[5] ? { markId: parts[5] } : {}) }
      // read/<work>/<holding>[/list/<id>][/on|/end]: from a reading list; "on" from the issue before,
      // "end" turning back from the one after.
      if (parts[3] === 'list' || parts[3] === 'on' || parts[3] === 'end') {
        const list = parts[3] === 'list' ? parts[4] : undefined
        const how = parts[list ? 5 : 3]
        return { name: 'read', workId: parts[1], holdingId: parts[2], ...(list ? { list } : {}), ...(how === 'on' ? { on: true } : how === 'end' ? { end: true } : {}) }
      }
      // read/<work>/<holding>/setlist/<shelf>[/end]: the PDFs of a shelf, one after another.
      if (parts[3] === 'setlist' && parts[4]) return { name: 'read', workId: parts[1], holdingId: parts[2], setlist: parts[4], ...(parts[5] === 'end' ? { end: true } : { on: true }) }
      return { name: 'read', workId: parts[1], holdingId: parts[2], ...(parts[3] === 'read-along' ? { readAlong: true } : {}) }
    case 'side':
      // side/<work>/<holding>[/<work>/<holding>]: two books open next to each other.
      if (!parts[1] || !parts[2]) return { name: 'home' }
      return { name: 'side', first: { workId: parts[1], holdingId: parts[2] }, second: parts[3] && parts[4] ? { workId: parts[3], holdingId: parts[4] } : null }
    case 'search':
      return { name: 'search', q: parts.slice(1).join('/') }
    case 'together':
      // A link to listen to a book at the same time as others.
      return parts[1] ? { name: 'together', code: parts[1] } : { name: 'home' }
    case 'start':
      // What a tag or a home-screen button opens: goes on with the book at once.
      return parts[1] && parts[2] ? { name: 'start', workId: parts[1], holdingId: parts[2] } : { name: 'home' }
    case 'shelves':
      return parts[1] ? { name: 'shelf', id: parts[1] } : { name: 'page', page: 'shelves' }
    case 'podcasts':
      return parts[1] ? { name: 'podcast', id: parts[1] } : { name: 'page', page: 'podcasts' }
    case 'year':
      return /^\d{4}$/.test(parts[1] ?? '') ? { name: 'year', year: Number(parts[1]) } : { name: 'page', page: 'stats' }
    case 'month':
      return /^\d{4}-(0[1-9]|1[0-2])$/.test(parts[1] ?? '') ? { name: 'month', month: parts[1] } : { name: 'page', page: 'stats' }
    case 'connect':
      // An AI assistant sent the person here to ask for access; the rest is its signed request.
      return parts[1] ? { name: 'connect', ticket: parts[1] } : { name: 'home' }
    case 'account':
      // A notification about a new sign-in opens the page at that session.
      return parts[1] === 'session' && parts[2] ? { name: 'session', id: parts[2] } : { name: 'page', page: 'account' }
    case 'reset':
    case 'invite':
      // One-time links, for people who can't sign in yet.
      return parts[1] ? { name: 'link', kind: parts[0], code: parts[1] } : { name: 'home' }
    case 'series':
    case 'authors':
      return parts[1] ? { name: 'person', kind: parts[0], id: parts[1] } : { name: 'page', page: parts[0] }
    default:
      return { name: 'page', page: parts[0] }
  }
}

export const href = {
  home: () => '#/',
  library: (id?: string) => (id ? `#/library/${encodeURIComponent(id)}` : '#/library'),
  work: (id: string) => `#/work/${encodeURIComponent(id)}`,
  read: (workId: string, holdingId: string, readAlong = false) => `#/read/${encodeURIComponent(workId)}/${encodeURIComponent(holdingId)}${readAlong ? '/read-along' : ''}`,
  start: (workId: string, holdingId: string) => `#/start/${encodeURIComponent(workId)}/${encodeURIComponent(holdingId)}`,
  side: (...copies: { workId: string; holdingId: string }[]) => `#/side/${copies.map((c) => `${encodeURIComponent(c.workId)}/${encodeURIComponent(c.holdingId)}`).join('/')}`,
  setlist: (piece: { workId: string; holdingId: string }, shelfId: string, end = false) => `#/read/${encodeURIComponent(piece.workId)}/${encodeURIComponent(piece.holdingId)}/setlist/${encodeURIComponent(shelfId)}${end ? '/end' : ''}`,
  issue: (workId: string, holdingId: string, { list, on, end }: { list?: string; on?: boolean; end?: boolean } = {}) =>
    `#/read/${encodeURIComponent(workId)}/${encodeURIComponent(holdingId)}${list ? `/list/${encodeURIComponent(list)}` : ''}${end ? '/end' : on ? '/on' : ''}`,
  find: (workId: string, holdingId: string, words: string, section?: string | null) =>
    `#/read/${encodeURIComponent(workId)}/${encodeURIComponent(holdingId)}/find/${encodeURIComponent(words)}${section ? `/${encodeURIComponent(section)}` : ''}`,
  mark: (workId: string, holdingId: string, locator: string, markId?: string) =>
    `#/read/${encodeURIComponent(workId)}/${encodeURIComponent(holdingId)}/mark/${encodeURIComponent(locator)}${markId ? `/${encodeURIComponent(markId)}` : ''}`,
  search: (q = '') => `#/search${q ? `/${encodeURIComponent(q)}` : ''}`,
  shelf: (id: string) => `#/shelves/${encodeURIComponent(id)}`,
  playlist: (id: string) => `#/playlists/${encodeURIComponent(id)}`,
  podcast: (id: string) => `#/podcasts/${encodeURIComponent(id)}`,
  person: (kind: 'series' | 'authors', id: string) => `#/${kind}/${encodeURIComponent(id)}`,
  page: (p: string) => `#/${p}`
}

/** Sent just before navigate() changes the address, so a page change by the app is told apart from Back. */
export const NAVIGATE_EVENT = 'biblionox:navigate'

export function navigate(to: string) {
  window.dispatchEvent(new Event(NAVIGATE_EVENT))
  window.location.hash = to.replace(/^#/, '')
}

/** Sent after the address is changed in place, with no new page. */
export const REPLACE_EVENT = 'biblionox:replaced'

/** Writes the address of what is on screen now, without adding to the history or changing the page. */
export function replaceAddress(to: string) {
  if (window.location.hash === to) return
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${to}`)
  window.dispatchEvent(new Event(REPLACE_EVENT))
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash))
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}
