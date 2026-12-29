/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock('react-native-nitro-player', () => require('react-native-nitro-player/mock'))

// The SQLite key-value store and secure storage need native code; tests keep them in memory.
jest.mock('expo-sqlite/kv-store', () => {
  const data = new Map<string, string>()
  const Storage = {
    getItemSync: (k: string) => data.get(k) ?? null,
    setItemSync: (k: string, v: string) => void data.set(k, v),
    removeItemSync: (k: string) => data.delete(k),
    getAllKeysSync: () => [...data.keys()],
    clearSync: () => (data.clear(), true)
  }
  return { Storage, default: Storage }
})

jest.mock('expo-secure-store', () => {
  const data = new Map<string, string>()
  return {
    getItemAsync: async (k: string) => data.get(k) ?? null,
    setItemAsync: async (k: string, v: string) => void data.set(k, v),
    deleteItemAsync: async (k: string) => void data.delete(k),
    canUseBiometricAuthentication: () => true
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

// Shake detection reads the accelerometer; tests drive it by hand.
jest.mock('expo-sensors', () => {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  const listeners = new Set<Function>()
  return {
    Accelerometer: {
      setUpdateInterval: jest.fn(),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
      addListener: (fn: Function) => {
        listeners.add(fn)
        return { remove: () => listeners.delete(fn) }
      },
      emit: (reading: object) => listeners.forEach((fn) => fn(reading)),
      listenerCount: () => listeners.size
    }
  }
})

// Push, Siri, quick actions and widgets need native code; tests record what the app asks of them.
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: 'ExponentPushToken[test-token-1234]' })),
  setNotificationChannelAsync: jest.fn(async () => null),
  getLastNotificationResponse: jest.fn(() => null),
  clearLastNotificationResponse: jest.fn(),
  scheduleNotificationAsync: jest.fn(async () => 'id'),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  SchedulableTriggerInputTypes: { WEEKLY: 'weekly' },
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  setBadgeCountAsync: jest.fn(async () => true),
  AndroidImportance: { DEFAULT: 3, MAX: 7 }
}))
jest.mock('expo-device', () => ({ isDevice: true, deviceName: 'Test phone' }))
jest.mock('expo-app-intents', () => ({ useAppIntents: jest.fn(), removePendingInvocationAsync: jest.fn(async () => undefined) }))
jest.mock('expo-quick-actions', () => ({ setItems: jest.fn(async () => undefined), addListener: jest.fn(() => ({ remove: jest.fn() })), initial: null }))
