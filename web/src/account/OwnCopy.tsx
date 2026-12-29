import { useState } from 'react'
import { rt } from '../lib/readingText'
import { download } from '../tools/api'

/** Everything a person made here, in one file to keep. */
export function OwnCopy() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function get() {
    setBusy(true)
    setError(null)
    try {
      await download('/account/export', `biblionox-${new Date().toISOString().slice(0, 10)}.json`)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-labelledby="own-copy">
      <h2 id="own-copy">{rt('own.title')}</h2>
      <p className="muted">{rt('own.help')}</p>
      <button type="button" disabled={busy} onClick={() => void get()}>
        {rt('own.get')}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
