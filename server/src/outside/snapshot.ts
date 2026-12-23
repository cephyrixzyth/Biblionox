import type { Request } from 'express'
import { requestAccess, type Access } from '../auth/access.js'

/**
 * A person's view of the library, built for lists that other apps ask for over and over, and
 * kept for half a minute. A change to what the person may see is used at once, since the view
 * is kept under exactly what they could see when it was built.
 */
export function perPerson<T>(build: (access: Access, variant: string) => Promise<T>, ms = 30_000) {
  const kept = new Map<string, { key: string; at: number; value: Promise<T> }>()
  const get = async (req: Request, variant = ''): Promise<T> => {
    const access = await requestAccess(req)
    const slot = `${access.userId}\0${variant}`
    const key = JSON.stringify(access)
    const hit = kept.get(slot)
    if (hit && hit.key === key && Date.now() - hit.at < ms) return hit.value
    const value = build(access, variant)
    kept.set(slot, { key, at: Date.now(), value })
    if (kept.size > 200) kept.delete(kept.keys().next().value!)
    value.catch(() => kept.delete(slot))
    return value
  }
  return Object.assign(get, { clear: () => kept.clear() })
}
