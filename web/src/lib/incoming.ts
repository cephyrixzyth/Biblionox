import { navigate } from '../router'

/** Books handed over by the computer or phone: opened with this app, or shared to it from another. */
let opened: File[] = []
const listeners = new Set<() => void>()
const SHARED = 'biblionox-shared'

interface LaunchQueue {
  setConsumer(consumer: (launch: { files?: { getFile(): Promise<File> }[] }) => void): void
}

/** Called once at the start. Only the installed app is given files by "Open with". */
export function listenForOpened(queue = (window as unknown as { launchQueue?: LaunchQueue }).launchQueue) {
  queue?.setConsumer((launch) => {
    if (!launch.files?.length) return
    void Promise.all(launch.files.map((f) => f.getFile())).then(
      (files) => {
        opened = files
        navigate('#/add-books')
        listeners.forEach((l) => l())
      },
      () => undefined
    )
  })
}

export function onIncoming(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** What was handed over and not yet dealt with. The service worker keeps shared ones, as it has no page to give them to. */
export async function incoming(): Promise<File[]> {
  if (typeof caches === 'undefined' || !(await caches.has(SHARED))) return opened
  const cache = await caches.open(SHARED)
  const shared = await Promise.all(
    (await cache.keys()).map(async (key) => {
      const res = (await cache.match(key))!
      return new File([await res.blob()], decodeURIComponent(res.headers.get('x-name') ?? 'book'))
    })
  )
  return [...opened, ...shared]
}

export async function forgetIncoming() {
  opened = []
  if (typeof caches !== 'undefined') await caches.delete(SHARED)
}
