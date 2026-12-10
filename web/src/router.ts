import { useEffect, useState } from 'react'

export type Route =
  | { name: 'home' }
  | { name: 'library'; id?: string }
  | { name: 'work'; id: string }
  | { name: 'read'; workId: string; holdingId: string; readAlong?: boolean }
  | { name: 'person'; kind: 'series' | 'authors'; id: string }
  | { name: 'shelf'; id: string }
  | { name: 'page'; page: string }

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent)
  switch (parts[0]) {
    case undefined:
    case '':
    case 'home':
      return { name: 'home' }
    case 'library':
      return { name: 'library', id: parts[1] }
    case 'work':
      return parts[1] ? { name: 'work', id: parts[1] } : { name: 'home' }
    case 'read':
      return parts[1] && parts[2] ? { name: 'read', workId: parts[1], holdingId: parts[2], ...(parts[3] === 'read-along' ? { readAlong: true } : {}) } : { name: 'home' }
    case 'shelves':
      return parts[1] ? { name: 'shelf', id: parts[1] } : { name: 'page', page: 'shelves' }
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
  shelf: (id: string) => `#/shelves/${encodeURIComponent(id)}`,
  person: (kind: 'series' | 'authors', id: string) => `#/${kind}/${encodeURIComponent(id)}`,
  page: (p: string) => `#/${p}`
}

export function navigate(to: string) {
  window.location.hash = to.replace(/^#/, '')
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
