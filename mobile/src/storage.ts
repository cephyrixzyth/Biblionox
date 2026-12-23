import { Storage } from 'expo-sqlite/kv-store'

/** Small synchronous key-value store kept in SQLite on the device. */
export const kv = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = Storage.getItemSync(key)
      return raw === null ? fallback : (JSON.parse(raw) as T)
    } catch {
      return fallback
    }
  },
  set(key: string, value: unknown) {
    Storage.setItemSync(key, JSON.stringify(value))
  },
  remove(key: string) {
    Storage.removeItemSync(key)
  },
  keys(): string[] {
    try {
      return Storage.getAllKeysSync()
    } catch {
      return []
    }
  }
}
