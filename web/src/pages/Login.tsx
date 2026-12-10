import type { BiblionoxClient, SessionUser } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { t } from '../i18n'

/** Sign-in, or on a new server with no accounts yet, the first-run screen that creates the admin. */
export function Login({ client, onSignedIn }: { client: BiblionoxClient; onSignedIn: (token: string, user: SessionUser) => void }) {
  const [setup, setSetup] = useState<boolean | null>(null)
  const [demo, setDemo] = useState<{ username: string; password: string } | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    client.setupNeeded().then(setSetup, () => setSetup(false))
    client.about().then((a) => setDemo(a.demo ?? null), () => undefined)
  }, [client])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (setup && password !== confirm) return setError(t('setup.mismatch'))
    setBusy(true)
    try {
      if (setup) await client.setup(username, password)
      const { token, user } = await client.login(username, password)
      onSignedIn(token, user)
    } catch (err) {
      setError(setup ? (err as Error).message : t('login.failed'))
    } finally {
      setBusy(false)
    }
  }

  if (setup === null) return null
  return (
    <main className="login" id="main">
      <form onSubmit={submit} aria-labelledby="login-title">
        <p className="wordmark">{t('app.name')}</p>
        <h1 id="login-title">{setup ? t('setup.title') : t('login.title')}</h1>
        {setup && <p>{t('setup.intro')}</p>}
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
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {setup ? t('setup.submit') : t('login.submit')}
        </button>
      </form>
    </main>
  )
}
