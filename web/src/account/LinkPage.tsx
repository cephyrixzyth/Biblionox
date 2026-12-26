import type { BiblionoxClient, SessionUser } from '@biblionox/api-client'
import { ApiError } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { t, type StringKey } from '../i18n'
import { href, navigate } from '../router'

/** What a one-time link opens: choosing a new password, or making the account someone was invited to. */
export function LinkPage({ client, kind, code, onSignedIn }: { client: BiblionoxClient; kind: 'reset' | 'invite'; code: string; onSignedIn: (token: string, user: SessionUser) => void }) {
  const [found, setFound] = useState<{ username?: string; role?: string } | null>(null)
  const [gone, setGone] = useState<string | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const reset = kind === 'reset'

  useEffect(() => {
    const check: Promise<{ username?: string; role?: string }> = reset ? client.checkResetLink(code) : client.checkInvite(code)
    check.then(setFound, (err: unknown) => {
      const status = err instanceof ApiError ? err.status : 0
      setGone(status === 410 ? t(reset ? 'link.resetGone' : 'link.inviteGone') : status === 429 ? t('login.tooMany') : (err as Error).message)
    })
  }, [client, code])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (password !== again) return setError(t('setup.mismatch'))
    setBusy(true)
    try {
      if (reset) {
        await client.resetPassword(code, password)
        setDone(true)
      } else {
        const { token, user } = await client.acceptInvite(code, username, password)
        navigate(href.home())
        onSignedIn(token, user)
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const toSignIn = (
    <a className="button" href={href.home()}>
      {t('link.toSignIn')}
    </a>
  )

  return (
    <main className="login" id="main">
      <form onSubmit={submit} aria-labelledby="link-title">
        <p className="wordmark">{t('app.name')}</p>
        <h1 id="link-title">{t(reset ? 'link.resetTitle' : 'link.inviteTitle')}</h1>
        {gone && (
          <>
            <p role="alert">{gone}</p>
            {toSignIn}
          </>
        )}
        {done && (
          <>
            <p role="status">{t('link.resetDone')}</p>
            {toSignIn}
          </>
        )}
        {found && !done && (
          <>
            <p>{reset ? t('link.resetFor', { name: found.username ?? '' }) : t('link.inviteHelp', { role: t(`role.${found.role}` as StringKey) })}</p>
            {reset ? (
              // Tells password managers whose password this is.
              <input type="hidden" name="username" autoComplete="username" value={found.username ?? ''} readOnly />
            ) : (
              <label>
                {t('login.username')}
                <input autoComplete="username" maxLength={100} value={username} onChange={(e) => setUsername(e.target.value)} required />
              </label>
            )}
            <label>
              {t('link.password')}
              <input type="password" autoComplete="new-password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required />
            </label>
            <label>
              {t('setup.confirm')}
              <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
            </label>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              {t(reset ? 'link.resetSubmit' : 'link.inviteSubmit')}
            </button>
          </>
        )}
      </form>
    </main>
  )
}
