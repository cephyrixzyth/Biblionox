/**
 * An address handed to the app from outside: by the share menu of a phone, or by the bookmark
 * button. It comes as ?save=… or ?url=…&text=… before the page's own address, and is kept for the
 * page that saves articles, through signing in if need be.
 */
const KEY = 'biblionox.save'

export function sharedAddress(search: string): string | null {
  const given = new URLSearchParams(search)
  for (const name of ['save', 'url', 'text', 'title']) {
    // Android puts the address in the text, sometimes after the page's title.
    const found = /https?:\/\/\S+/i.exec(given.get(name) ?? '')?.[0]
    if (found) return found
  }
  return null
}

/** Called once as the app starts. */
export function takeShared(location: Location = window.location) {
  if (!location.search) return
  const url = sharedAddress(location.search)
  if (!url) return
  sessionStorage.setItem(KEY, url)
  window.history.replaceState(null, '', `${location.pathname}#/from-web`)
}

export function pendingShared(): string {
  const url = sessionStorage.getItem(KEY) ?? ''
  sessionStorage.removeItem(KEY)
  return url
}

/** The bookmark: opens this server with the address of the page it is pressed on. */
export const bookmark = (origin: string) => `javascript:void(open(${JSON.stringify(`${origin}/?save=`)}+encodeURIComponent(location.href)))`
