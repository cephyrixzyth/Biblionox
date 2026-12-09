import type { BiblionoxClient, SessionUser } from '@biblionox/api-client'
import { useState, type FormEvent } from 'react'
import { t } from '../i18n'

export function Login({ client, onSignedIn }: { client: BiblionoxClient; onSignedIn: (token: string, user: SessionUser) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(false)
    try {
      const { token, user } = await client.login(username, password)
      onSignedIn(token, user)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login" id="main">
      <form onSubmit={submit} aria-labelledby="login-title">
        <p className="wordmark">{t('app.name')}</p>
        <h1 id="login-title">{t('login.title')}</h1>
        <label>
          {t('login.username')}
          <input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </label>
        <label>
          {t('login.password')}
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && (
          <p role="alert" className="error">
            {t('login.failed')}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {t('login.submit')}
        </button>
      </form>
    </main>
  )
}
