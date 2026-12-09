import type { BiblionoxClient, FileInfo } from '@biblionox/api-client'

/** Cache Storage bucket for files saved for offline use. The service worker reads the same bucket. */
export const FILE_CACHE = 'biblionox-files'

function hasCaches() {
  return typeof caches !== 'undefined'
}

/** Cache key: the file URL without the token, so the key survives a new sign-in. */
function key(file: Pick<FileInfo, 'url'>) {
  return new URL(file.url, window.location.origin).toString()
}

export async function isSaved(files: Pick<FileInfo, 'url'>[]): Promise<boolean> {
  if (!hasCaches() || !files.length) return false
  const cache = await caches.open(FILE_CACHE)
  for (const f of files) if (!(await cache.match(key(f)))) return false
  return true
}

/** Downloads every file into the offline cache. Calls onProgress with a 0..1 fraction. */
export async function saveOffline(client: BiblionoxClient, files: FileInfo[], onProgress?: (f: number) => void): Promise<void> {
  if (!hasCaches()) throw new Error('Offline storage is not available in this browser')
  const cache = await caches.open(FILE_CACHE)
  let done = 0
  for (const f of files) {
    if (!(await cache.match(key(f)))) {
      const res = await fetch(client.fileUrl(f))
      if (!res.ok) throw new Error(`Download failed with ${res.status}`)
      await cache.put(key(f), res)
    }
    onProgress?.(++done / files.length)
  }
  // Ask the browser not to evict saved books under storage pressure.
  await navigator.storage?.persist?.().catch(() => false)
}

export async function removeOffline(files: Pick<FileInfo, 'url'>[]): Promise<void> {
  if (!hasCaches()) return
  const cache = await caches.open(FILE_CACHE)
  await Promise.all(files.map((f) => cache.delete(key(f))))
}

/** Loads a file as a blob, from the offline cache when it's there. */
export async function loadFile(client: BiblionoxClient, file: FileInfo): Promise<Blob> {
  if (hasCaches()) {
    const hit = await (await caches.open(FILE_CACHE)).match(key(file))
    if (hit) return hit.blob()
  }
  const res = await fetch(client.fileUrl(file))
  if (!res.ok) throw new Error(`Loading the file failed with ${res.status}`)
  return res.blob()
}

/** A URL for media elements: the network URL; the service worker answers from the cache when offline. */
export function mediaUrl(client: BiblionoxClient, file: FileInfo): string {
  return client.fileUrl(file)
}
