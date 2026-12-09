import { useEffect, useState, type ReactNode } from 'react'
import { signedIn } from './api'
import { s } from './strings'

/** Loads data once (and again on reload()), with loading and error states. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    load().then(
      (d) => live && (setData(d), setError(null)),
      (e: Error) => live && setError(e.message)
    )
    return () => {
      live = false
    }
  }, [tick, ...deps])
  return { data, error, reload: () => setTick((n) => n + 1) }
}

/** Wraps an action button's handler: shows a busy state and reports errors. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null)
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true)
    setMessage(null)
    try {
      const text = await fn()
      if (text) setMessage({ text })
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }
  return { busy, message, run, setMessage }
}

export function Notice({ message }: { message: { text: string; error?: boolean } | null }) {
  if (!message) return null
  return (
    <p className={message.error ? 'tools-notice tools-error' : 'tools-notice'} role={message.error ? 'alert' : 'status'}>
      {message.text}
    </p>
  )
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="tools-section" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  )
}

export function RequireSignIn({ children }: { children: ReactNode }) {
  return signedIn() ? <>{children}</> : <p>{s('signin.needed')}</p>
}
