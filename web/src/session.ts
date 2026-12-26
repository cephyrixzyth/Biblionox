import { BiblionoxClient, type SessionUser } from '@biblionox/api-client'
import { currentLocale } from './i18n'

const TOKEN_KEY = 'biblionox.token'
const USER_KEY = 'biblionox.user'

export function createClient(base = window.location.origin) {
  const client = new BiblionoxClient(base, localStorage.getItem(TOKEN_KEY) ?? undefined)
  client.language = currentLocale
  return client
}

export function storedUser(): SessionUser | null {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) ?? 'null')
  } catch {
    return null
  }
}

export function saveSession(client: BiblionoxClient, token: string, user: SessionUser) {
  localStorage.setItem(TOKEN_KEY, token)
  localStorage.setItem(USER_KEY, JSON.stringify(user))
  client.setToken(token)
}

export function clearSession(client: BiblionoxClient) {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
  client.setToken(undefined)
}

/** A short name for this browser, stored with each progress entry. */
export function deviceName(): string {
  const ua = navigator.userAgent
  const kind = /iPhone|Android.+Mobile/.test(ua) ? 'phone' : /iPad|Android/.test(ua) ? 'tablet' : 'desktop'
  return `web (${kind})`
}
