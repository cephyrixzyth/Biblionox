/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock('react-native-nitro-player', () => require('react-native-nitro-player/mock'))

// The SQLite key-value store and secure storage need native code; tests keep them in memory.
jest.mock('expo-sqlite/kv-store', () => {
  const data = new Map<string, string>()
  const Storage = {
    getItemSync: (k: string) => data.get(k) ?? null,
    setItemSync: (k: string, v: string) => void data.set(k, v),
    removeItemSync: (k: string) => data.delete(k),
    clearSync: () => (data.clear(), true)
  }
  return { Storage, default: Storage }
})

jest.mock('expo-secure-store', () => {
  const data = new Map<string, string>()
  return {
    getItemAsync: async (k: string) => data.get(k) ?? null,
    setItemAsync: async (k: string, v: string) => void data.set(k, v),
    deleteItemAsync: async (k: string) => void data.delete(k)
  }
})

jest.mock('expo-file-system', () => {
  class File {
    uri: string
    constructor(...parts: unknown[]) {
      this.uri = parts.map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri)).join('/')
    }
    get exists() {
      return false
    }
    size = 0
  }
  class Directory extends File {
    create() {}
    delete() {}
  }
  return { File, Directory, Paths: { document: { uri: 'file:///doc' }, cache: { uri: 'file:///cache' } } }
})
