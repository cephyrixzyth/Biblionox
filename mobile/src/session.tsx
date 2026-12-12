import { ApiError, BiblionoxClient, type SessionUser } from '@biblionox/api-client'
import * as SecureStore from 'expo-secure-store'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Platform } from 'react-native'
import { t } from './i18n'
import { unregisterPush } from './push'
import { kv } from './storage'

const SERVER_KEY = 'session.server'
const USER_KEY = 'session.user'
const TOKEN_KEY = 'biblionox.token'

export interface Session {
  /** Null until the stored session has been read. */
  ready: boolean
  server: string | null
  user: SessionUser | null
  client: BiblionoxClient
  /** Resolves to 'code' when two-step sign-in is on: then call confirmCode with the code. */
  signIn(server: string, username: string, password: string): Promise<void | 'code'>
  confirmCode(code: string): Promise<void>
  signOut(): Promise<void>
}

const Ctx = createContext<Session | null>(null)

export function useSession(): Session {
  const s = useContext(Ctx)
  if (!s) throw new Error('useSession outside SessionProvider')
  return s
}

/** Shown in the server's progress history as where a position came from. */
export function deviceName(): string {
  return Platform.OS === 'ios' ? 'Biblionox for iOS' : 'Biblionox for Android'
}

/** Accepts "host:port", "http://host" and trailing slashes; plain names get http://. */
export function normaliseServer(input: string): string {
  let s = input.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`
  const url = new URL(s)
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
}

/** Checks the address answers as a Biblionox server before asking for a password. */
export async function checkServer(server: string, fetchImpl: typeof fetch = fetch, timeoutMs = 15000): Promise<void> {
  let name: string | undefined
  // An address that never answers would otherwise leave the button spinning.
  const timed: typeof fetch = (input, init) => {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), timeoutMs)
    return fetchImpl(input, { ...init, signal: abort.signal }).finally(() => clearTimeout(timer))
  }
  try {
    const about = await new BiblionoxClient(server, undefined, timed).about()
    name = about.name
  } catch (e) {
    if (e instanceof ApiError) throw new Error(t('signin.notBiblionox'))
    throw new Error(t('signin.badServer'))
  }
  if (name !== 'Biblionox') throw new Error(t('signin.notBiblionox'))
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [server, setServer] = useState<string | null>(() => kv.get<string | null>(SERVER_KEY, null))
  const [user, setUser] = useState<SessionUser | null>(() => kv.get<SessionUser | null>(USER_KEY, null))
  const client = useMemo(() => new BiblionoxClient(server ?? 'http://localhost'), [server])

  useEffect(() => {
    let live = true
    SecureStore.getItemAsync(TOKEN_KEY)
      .then((token) => {
        if (!live) return
        if (token) client.setToken(token)
        else setUser(null)
      })
      .finally(() => live && setReady(true))
    return () => {
      live = false
    }
  }, [client])

  // Between the password and the code of a two-step sign-in.
  const pending = useRef<{ base: string; ticket: string } | null>(null)

  const finish = useCallback(async (base: string, token: string, u: SessionUser) => {
    try {
      await SecureStore.setItemAsync(TOKEN_KEY, token)
    } catch {
      // The device's secure storage refused the sign-in (a build without keychain access, for one).
      throw new Error(t('signin.cantSave'))
    }
    kv.set(SERVER_KEY, base)
    kv.set(USER_KEY, u)
    setServer(base)
    setUser(u)
  }, [])

  const signIn = useCallback(
    async (address: string, username: string, password: string): Promise<void | 'code'> => {
      const base = normaliseServer(address)
      await checkServer(base)
      const c = new BiblionoxClient(base)
      let login: Awaited<ReturnType<BiblionoxClient['login']>>
      try {
        login = await c.login(username, password, deviceName())
      } catch (e) {
        if (e instanceof ApiError && e.status === 429) throw new Error(t('signin.tooMany'))
        if (e instanceof ApiError && e.status === 403) throw new Error(e.message)
        throw new Error(e instanceof ApiError && e.status === 401 ? t('signin.wrong') : t('signin.badServer'))
      }
      if ('twoFactor' in login) {
        pending.current = { base, ticket: login.ticket }
        return 'code'
      }
      await finish(base, login.token, login.user)
    },
    [finish]
  )

  const confirmCode = useCallback(
    async (code: string) => {
      const p = pending.current
      if (!p) throw new Error(t('signin.codeExpired'))
      try {
        const { token, user: u } = await new BiblionoxClient(p.base).loginTwoFactor(p.ticket, code)
        pending.current = null
        await finish(p.base, token, u)
      } catch (e) {
        if (e instanceof ApiError && e.status === 429) throw new Error(t('signin.tooMany'))
        throw new Error(e instanceof ApiError && e.status === 401 ? t('signin.badCode') : t('signin.badServer'))
      }
    },
    [finish]
  )

  const signOut = useCallback(async () => {
    // The server stops pushing to this phone while the token still works.
    await unregisterPush(client)
    // Ends the session on the server too, when it can be reached.
    await client.logout().catch(() => undefined)
    await SecureStore.deleteItemAsync(TOKEN_KEY)
    kv.remove(USER_KEY)
    client.setToken(undefined)
    setUser(null)
  }, [client])

  const value = useMemo<Session>(() => ({ ready, server, user, client, signIn, confirmCode, signOut }), [ready, server, user, client, signIn, confirmCode, signOut])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
