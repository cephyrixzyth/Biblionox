import { ApiError, type BiblionoxClient, type SessionUser, type SignInMethods } from '@biblionox/api-client'
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser'
import { useEffect, useState, type FormEvent } from 'react'
import { Scene } from '../components/Scene'
import { t } from '../i18n'

/** The page someone was headed for when they left for the single sign-on provider. */
const AFTER_SIGN_ON = 'biblionox.afterSignOn'

/** Takes the single sign-on hand-off (?sso= or ?ssoError=) out of the address, so a reload doesn't reuse it. */
function takeSignOnParams(): { code: string | null; error: string | null } {
  const params = new URLSearchParams(window.location.search)
  const code = params.get('sso')
  const error = params.get('ssoError')
  if (code || error) {
    params.delete('sso')
    params.delete('ssoError')
    const rest = params.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`)
    // The provider sends people back to the front page: go on to where they were headed (a shared
    // link, an AI assistant asking to connect).
    const wanted = sessionStorage.getItem(AFTER_SIGN_ON)
    sessionStorage.removeItem(AFTER_SIGN_ON)
    if (wanted?.startsWith('#/') && !window.location.hash) window.location.hash = wanted
  }
  return { code, error }
}

const Brand = () => (
  <p className="brand">
    <img className="brand-mark" src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width={30} height={30} />
    <span className="wordmark">{t('app.name')}</span>
  </p>
)

/**
 * Sign-in: password (with a second step for two-step sign-in), single sign-on, or a trusted
 * sign-in portal. On a new server with no accounts yet, the first-run screen that creates the admin.
 */
export function Login({ client, onSignedIn }: { client: BiblionoxClient; onSignedIn: (token: string, user: SessionUser) => void }) {
  const [setup, setSetup] = useState<boolean | null>(null)
  const [methods, setMethods] = useState<SignInMethods>({ password: true, sso: null, proxy: false })
  const [demo, setDemo] = useState<{ username: string; password: string } | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [ticket, setTicket] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState<'ask' | 'sent' | null>(null)

  useEffect(() => {
    const handoff = takeSignOnParams()
    if (handoff.error) setError(t('login.ssoError', { message: handoff.error }))
    if (handoff.code) {
      setBusy(true)
      client
        .finishSignOn(handoff.code)
        .then(({ token, user }) => onSignedIn(token, user))
        .catch((err: Error) => setError(t('login.ssoError', { message: err.message })))
        .finally(() => setBusy(false))
    }
    client.setupNeeded().then(setSetup, () => setSetup(false))
    client.about().then((a) => setDemo(a.demo ?? null), () => undefined)
    client.signInMethods().then(setMethods, () => undefined)
  }, [client])

  const failed = (err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.status === 429) return t('login.tooMany')
    if (err instanceof ApiError && err.status === 403) return err.message
    return fallback
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (setup && password !== confirm) return setError(t('setup.mismatch'))
    setBusy(true)
    try {
      if (setup) {
        await client.setup(username, password)
        // The account exists now: if signing in fails, the next try signs in rather than setting up again.
        setSetup(false)
      }
      const result = await client.login(username, password)
      if ('twoFactor' in result) {
        setTicket(result.ticket)
        setCode('')
      } else onSignedIn(result.token, result.user)
    } catch (err) {
      setError(setup ? (err as Error).message : failed(err, t('login.failed')))
    } finally {
      setBusy(false)
    }
  }

  async function askReset(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await client.forgotPassword(username)
      setForgot('sent')
    } catch (err) {
      setError(failed(err, (err as Error).message))
    } finally {
      setBusy(false)
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault()
    if (!ticket) return
    setError(null)
    setBusy(true)
    try {
      const { token, user } = await client.loginTwoFactor(ticket, code)
      onSignedIn(token, user)
    } catch (err) {
      // An expired ticket means starting over.
      if (err instanceof ApiError && err.code === 'expired') setTicket(null)
      setError(failed(err, (err as Error).message))
    } finally {
      setBusy(false)
    }
  }

  async function signOn() {
    setError(null)
    setBusy(true)
    try {
      const { url } = await client.startSignOn()
      sessionStorage.setItem(AFTER_SIGN_ON, window.location.hash)
      window.location.assign(url)
    } catch (err) {
      setError(t('login.ssoError', { message: (err as Error).message }))
      setBusy(false)
    }
  }

  async function withPasskey() {
    setError(null)
    setBusy(true)
    try {
      const response = await startAuthentication({ optionsJSON: (await client.startPasskey()) as unknown as Parameters<typeof startAuthentication>[0]['optionsJSON'] })
      const { token, user } = await client.finishPasskey(response)
      onSignedIn(token, user)
    } catch (err) {
      // Closing the browser's own window isn't a failure to report.
      if (!['NotAllowedError', 'AbortError'].includes((err as Error).name)) setError(t('login.passkeyFailed', { message: (err as Error).message }))
    } finally {
      setBusy(false)
    }
  }

  async function viaProxy() {
    setError(null)
    setBusy(true)
    try {
      const { token, user } = await client.proxySignIn()
      onSignedIn(token, user)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (setup === null) return null

  const alert = error && (
    <p role="alert" className="error">
      {error}
    </p>
  )

  if (ticket) {
    return (
      <main className="login" id="main">
        <Scene />
        <form onSubmit={verify} aria-labelledby="login-title">
          <Brand />
          <h1 id="login-title">{t('login.twoFactorTitle')}</h1>
          <p>{t('login.twoFactorHelp')}</p>
          <label>
            {t('login.code')}
            <input autoComplete="one-time-code" inputMode="text" autoFocus value={code} onChange={(e) => setCode(e.target.value)} required maxLength={20} />
          </label>
          {alert}
          <button className="primary" disabled={busy}>
            {t('login.verify')}
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setTicket(null)
              setError(null)
            }}
          >
            {t('login.back')}
          </button>
        </form>
      </main>
    )
  }

  if (forgot) {
    return (
      <main className="login" id="main">
        <form onSubmit={askReset} aria-labelledby="login-title">
          <p className="wordmark">{t('app.name')}</p>
          <h1 id="login-title">{t('login.forgotTitle')}</h1>
          {!methods.reset ? (
            <p>{t('login.forgotAdmin')}</p>
          ) : forgot === 'sent' ? (
            <p role="status">{t('login.forgotSent')}</p>
          ) : (
            <>
              <p>{t('login.forgotHelp')}</p>
              <label>
                {t('login.forgotAccount')}
                <input autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} required maxLength={255} />
              </label>
              {alert}
              <button className="primary" disabled={busy}>
                {t('login.forgotSend')}
              </button>
            </>
          )}
          <button
            type="button"
            className="link"
            onClick={() => {
              setForgot(null)
              setError(null)
            }}
          >
            {t('login.forgotBack')}
          </button>
        </form>
      </main>
    )
  }

  return (
    <main className="login" id="main">
      <Scene />
      <form onSubmit={submit} aria-labelledby="login-title">
        <Brand />
        <h1 id="login-title">{setup ? t('setup.title') : t('login.title')}</h1>
        {setup && <p>{t('setup.intro')}</p>}
        {!setup && methods.proxy && (
          <button type="button" className="primary" onClick={viaProxy} disabled={busy}>
            {t('login.proxy')}
          </button>
        )}
        {!setup && methods.sso && (
          <>
            <button type="button" className={methods.proxy ? undefined : 'primary'} onClick={signOn} disabled={busy}>
              {methods.sso.label}
            </button>
            <p className="muted login-or">{t('login.sso')}</p>
          </>
        )}
        {!setup && methods.passkey && browserSupportsWebAuthn() && (
          <button type="button" onClick={withPasskey} disabled={busy}>
            {t('login.passkey')}
          </button>
        )}
        {!setup && demo && (
          <p className="demo-hint">
            {t('login.demo', { username: demo.username, password: demo.password })}{' '}
            <button
              type="button"
              className="link"
              onClick={() => {
                setUsername(demo.username)
                setPassword(demo.password)
              }}
            >
              {t('login.demoFill')}
            </button>
          </p>
        )}
        <label>
          {t('login.username')}
          <input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </label>
        <label>
          {t('login.password')}
          <input type="password" autoComplete={setup ? 'new-password' : 'current-password'} minLength={setup ? 8 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {setup && (
          <label>
            {t('setup.confirm')}
            <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
          </label>
        )}
        {alert}
        <button className={methods.sso || methods.proxy ? undefined : 'primary'} disabled={busy}>
          {setup ? t('setup.submit') : t('login.submit')}
        </button>
        {!setup && !demo && (
          <button
            type="button"
            className="link"
            onClick={() => {
              setForgot('ask')
              setError(null)
            }}
          >
            {t('login.forgot')}
          </button>
        )}
      </form>
    </main>
  )
}
