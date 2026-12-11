// Reading incognito lasts for this browser tab only: nothing about the book is saved to the
// server or kept locally until it's turned off or the tab closes.
const KEY = 'biblionox.incognito'

function read(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}

export function isIncognito(holdingId: string): boolean {
  return read().includes(holdingId)
}

export function setIncognito(holdingIds: string[], on: boolean) {
  const now = new Set(read())
  for (const id of holdingIds) {
    if (on) now.add(id)
    else now.delete(id)
  }
  sessionStorage.setItem(KEY, JSON.stringify([...now]))
}
