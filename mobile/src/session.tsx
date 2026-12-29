import { ApiError, BiblionoxClient, type SessionUser, type SignInMethods } from '@biblionox/api-client'
import * as SecureStore from 'expo-secure-store'
import * as WebBrowser from 'expo-web-browser'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Platform } from 'react-native'
import { forgetHomeAddress, keepHomeAddressFor } from './homeAddress'
import { currentLocale, t } from './i18n'
import { claimPlaces } from './places'
import { unregisterPush } from './push'
import { headersFor, loadHeaders } from './serverHeaders'
import { kv } from './storage'

const SERVER_KEY = 'session.server'
const USER_KEY = 'session.user'
const TOKEN_KEY = 'biblionox.token'
/** Where the server sends the browser after single sign-on; the server accepts only this app's scheme. */
const SIGN_ON_RETURN = 'biblionox://sign-in'

export interface Session {
  /** Null until the stored session has been read. */
  ready: boolean
  server: string | null
  user: SessionUser | null
  client: BiblionoxClient
  /** Resolves to 'code' when two-step sign-in is on: then call confirmCode with the code. */
  signIn(server: string, username: string, password: string): Promise<void | 'code'>
  confirmCode(code: string): Promise<void>
  /** Single sign-on in the system browser. Resolves to 'cancelled' when the person closes it. */
  signInWithSso(server: string): Promise<void | 'cancelled'>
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
/** A client that asks for error messages in the language the app is showing. */
function connectTo(...args: ConstructorParameters<typeof BiblionoxClient>): BiblionoxClient {
  const client = new BiblionoxClient(...args)
  client.language = currentLocale
  client.extraHeaders = headersFor
  return client
}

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
    const about = await connectTo(server, undefined, timed).about()
    name = about.name
  } catch (e) {
    if (e instanceof ApiError) throw new Error(t('signin.notBiblionox'))
    throw new Error(t('signin.badServer'))
  }
  if (name !== 'Biblionox') throw new Error(t('signin.notBiblionox'))
}

/** What the server's sign-in offers, or null when the address doesn't answer as a Biblionox server. */
export async function signInMethods(address: string): Promise<SignInMethods | null> {
  try {
    const base = normaliseServer(address)
    await checkServer(base)
    return await connectTo(base).signInMethods()
  } catch {
    return null
  }
}

/** The one-time code in the address the browser came back with. Throws the provider's reason when it refused. */
export function signOnCode(returned: string): string {
  const params = new URLSearchParams(returned.split('#')[0].split('?')[1] ?? '')
  const refused = params.get('ssoError')
  if (refused) throw new Error(t('signin.ssoFailed', { message: refused }))
  const code = params.get('sso')
  if (!code) throw new Error(t('signin.codeExpired'))
  return code
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [server, setServer] = useState<string | null>(() => kv.get<string | null>(SERVER_KEY, null))
  const [user, setUser] = useState<SessionUser | null>(() => kv.get<SessionUser | null>(USER_KEY, null))
  // Replaced on sign-in by one that already has its token, so no screen asks the server without it.
  const [client, setClient] = useState(() => connectTo(server ?? 'http://localhost'))
  const stored = useRef(client)

  useEffect(() => {
    let live = true
    loadHeaders()
      .then(() => SecureStore.getItemAsync(TOKEN_KEY))
      .then((token) => {
        if (!live) return
        if (token) {
          stored.current.setToken(token)
          // An install from before owners were recorded: the places on it are this person's.
          const [at, who] = [kv.get<string | null>(SERVER_KEY, null), kv.get<SessionUser | null>(USER_KEY, null)]
          if (at && who) claimPlaces(`${at}|${who.id}`)
        } else setUser(null)
      })
      .finally(() => live && setReady(true))
    return () => {
      live = false
    }
  }, [])

  // The server ended this session (it expired, or was signed out from another device): forget it
  // here too, so the app shows sign-in instead of screens of failed requests.
  useEffect(() => {
    client.onSignedOut = () => {
      client.onSignedOut = undefined
      client.setToken(undefined)
      void SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => undefined)
      kv.remove(USER_KEY)
      setUser(null)
    }
    return () => {
      client.onSignedOut = undefined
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
    await keepHomeAddressFor(u.id)
    kv.set(SERVER_KEY, base)
    kv.set(USER_KEY, u)
    claimPlaces(`${base}|${u.id}`)
    setClient(connectTo(base, token))
    setServer(base)
    setUser(u)
  }, [])

  const signIn = useCallback(
    async (address: string, username: string, password: string): Promise<void | 'code'> => {
      const base = normaliseServer(address)
      await checkServer(base)
      const c = connectTo(base)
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
        const { token, user: u } = await connectTo(p.base).loginTwoFactor(p.ticket, code)
        pending.current = null
        await finish(p.base, token, u)
      } catch (e) {
        if (e instanceof ApiError && e.status === 429) throw new Error(t('signin.tooMany'))
        throw new Error(e instanceof ApiError && e.status === 401 ? t('signin.badCode') : t('signin.badServer'))
      }
    },
    [finish]
  )

  const signInWithSso = useCallback(
    async (address: string): Promise<void | 'cancelled'> => {
      const base = normaliseServer(address)
      await checkServer(base)
      const c = connectTo(base)
      try {
        const { url, proof } = await c.startSignOn({ returnTo: SIGN_ON_RETURN })
        const result = await WebBrowser.openAuthSessionAsync(url, SIGN_ON_RETURN)
        if (result.type !== 'success') return 'cancelled'
        // The proof never left this app, so another app that catches the address can't use the code.
        const { token, user: u } = await c.finishSignOn(signOnCode(result.url), deviceName(), proof)
        await finish(base, token, u)
      } catch (e) {
        if (e instanceof ApiError) throw new Error(t('signin.ssoFailed', { message: e.message }))
        throw e
      }
    },
    [finish]
  )

  const signOut = useCallback(async () => {
    // The server stops pushing to this phone while the token still works.
    // Neither call may hold the sign-out up: with no connection they could wait a minute or more,
    // and the button looked as if it did nothing.
    const soon = (work: Promise<unknown>) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const wait = new Promise((done) => (timer = setTimeout(done, 5000)))
      return Promise.race([work.catch(() => undefined), wait]).finally(() => clearTimeout(timer))
    }
    await soon(unregisterPush(client))
    // Ends the session on the server too, when it can be reached.
    await soon(client.logout())
    await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => undefined)
    await forgetHomeAddress()
    kv.remove(USER_KEY)
    client.setToken(undefined)
    setUser(null)
  }, [client])

  const value = useMemo<Session>(() => ({ ready, server, user, client, signIn, confirmCode, signInWithSso, signOut }), [ready, server, user, client, signIn, confirmCode, signInWithSso, signOut])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
