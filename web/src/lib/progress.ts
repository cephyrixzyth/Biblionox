import { createProgressQueue } from '@biblionox/api-client'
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
