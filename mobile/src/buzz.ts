import { useSyncExternalStore } from 'react'
import { Platform, Vibration } from 'react-native'
import { kv } from './storage'

/**
 * A short vibration under the finger when a page turns or a player button is pressed. Off until
 * chosen, and kept on the phone. Only on Android: without another package an iPhone can only give
 * the long buzz of a phone call.
 */
const KEY = 'buzz'
const listeners = new Set<() => void>()
let on = kv.get<boolean>(KEY, false) === true

export const canBuzz = () => Platform.OS === 'android'

export function setBuzz(wanted: boolean) {
  on = wanted
  kv.set(KEY, wanted)
  listeners.forEach((l) => l())
}

export const useBuzz = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => on
  )

export function buzz() {
  if (on && canBuzz()) Vibration.vibrate(12)
}
