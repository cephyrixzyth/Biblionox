import * as SecureStore from 'expo-secure-store'
import { useSyncExternalStore } from 'react'
import { t } from './i18n'
import { kv } from './storage'

/**
 * The app lock. A small secret is kept where the phone only hands it out after a face or
 * fingerprint; reading it back is the check. It keeps someone holding the unlocked phone out of
 * the app. It does not encrypt what the app has saved.
 */
const ON = 'lock.on'
const SECRET = 'biblionox.lock'
/** Away for less than this, such as to answer a message, doesn't lock it. */
export const GRACE_MS = 60_000

const options = () => ({ keychainService: SECRET, requireAuthentication: true, authenticationPrompt: t('lock.prompt') })

export interface LockState {
  on: boolean
  locked: boolean
  /** The app is not in front, so what it shows is covered in the phone's list of apps. */
  covered: boolean
}

let state: LockState | null = null
let leftAt: number | null = null
const listeners = new Set<() => void>()

/** Locked from the start when it is on. */
const read = (): LockState => {
  if (!state) {
    const on = kv.get(ON, false)
    state = { on, locked: on, covered: false }
  }
  return state
}
const change = (patch: Partial<LockState>) => {
  state = { ...read(), ...patch }
  listeners.forEach((f) => f())
}
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
export const useLock = () => useSyncExternalStore(subscribe, read, read)

/** Whether this phone has a face or fingerprint set up that is strong enough. */
export function canLock(): boolean {
  try {
    return SecureStore.canUseBiometricAuthentication()
  } catch {
    return false
  }
}

/** Turns the lock on, after a first check, so nobody locks themselves out with one that doesn't work. */
export async function lockOn(): Promise<void> {
  await SecureStore.setItemAsync(SECRET, 'open', options())
  if ((await SecureStore.getItemAsync(SECRET, options())) !== 'open') throw new Error(t('lock.failed'))
  kv.set(ON, true)
  change({ on: true, locked: false })
}

/** Turns it off, which needs the same check as opening it. */
export async function lockOff(): Promise<void> {
  if ((await ask()) !== 'open') throw new Error(t('lock.failed'))
  await forgetLock()
}

/** Without a check: for signing out, after which there is nothing left to guard. */
export async function forgetLock(): Promise<void> {
  kv.remove(ON)
  change({ on: false, locked: false, covered: false })
  await SecureStore.deleteItemAsync(SECRET, { keychainService: SECRET }).catch(() => undefined)
}

/** 'changed' when the phone threw the secret away, as it does when a face or fingerprint is added. */
async function ask(): Promise<'open' | 'no' | 'changed'> {
  try {
    return (await SecureStore.getItemAsync(SECRET, options())) === 'open' ? 'open' : 'changed'
  } catch {
    return 'no'
  }
}

let asking: Promise<'open' | 'no' | 'changed'> | null = null
/** Asks for the face or fingerprint, once however often it is called meanwhile. */
export function unlock(): Promise<'open' | 'no' | 'changed'> {
  asking ??= ask()
    .then((answer) => {
      if (answer === 'open') {
        leftAt = null
        change({ locked: false })
      }
      return answer
    })
    .finally(() => (asking = null))
  return asking
}

/** Told each time the app comes to the front or leaves it. */
export function appMoved(to: string, now = Date.now()) {
  if (!read().on) return
  if (to === 'active') {
    const away = leftAt === null ? 0 : now - leftAt
    leftAt = null
    change({ covered: false, locked: read().locked || away >= GRACE_MS })
    return
  }
  // The check itself takes the front for a moment on an iPhone ("inactive"); only leaving counts.
  if (to === 'background') leftAt ??= now
  change({ covered: true })
}
