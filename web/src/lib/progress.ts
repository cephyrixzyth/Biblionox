import { createProgressQueue, type ProgressSaver } from '@biblionox/api-client'
import { useEffect } from 'react'
import { deviceName } from '../session'
import { isIncognito } from './incognito'

// The queue itself is shared with the phone app; this is where the browser keeps it.
const queue = createProgressQueue({
  store: {
    get<T>(key: string, fallback: T): T {
      try {
        const raw = localStorage.getItem(key)
        return raw === null ? fallback : (JSON.parse(raw) as T)
      } catch {
        return fallback
      }
    },
    set(key, value) {
      localStorage.setItem(key, JSON.stringify(value))
    }
  },
  queueKey: 'biblionox.progressQueue',
  localPrefix: 'biblionox.position.',
  deviceName,
  skip: isIncognito
})

export const { localPosition, flushQueue, progressSaver } = queue

/**
 * Sends the place at once when the tab is closed or put in the background. Places are saved a
 * few seconds apart, so without this the last pages before closing only reached the server the
 * next time the book was opened in this browser.
 */
export function useSaveOnLeave(saver: ProgressSaver) {
  useEffect(() => {
    const save = () => void saver.flush()
    const hidden = () => document.visibilityState === 'hidden' && save()
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [saver])
}
