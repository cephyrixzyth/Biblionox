import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { rt } from '../lib/readingText'

/** How much of the start and end of this show's episodes to skip, for the person following it. */
export function ShowSkips({ showId }: { showId: string }) {
  const { client } = useApp()
  const [skips, setSkips] = useState<{ start: number; end: number } | null>(null)
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null)
  useEffect(() => {
    let live = true
    client.podcastSkips(showId).then(
      (s) => live && setSkips(s),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, showId])
  if (!skips) return null
  return (
    <details className="show-settings">
      <summary>{rt('skip.title')}</summary>
      <form
        className="settings"
        onSubmit={(e) => {
          e.preventDefault()
          setMessage(null)
          client.savePodcastSkips(showId, skips).then(
            (s) => (setSkips(s), setMessage({ text: rt('skip.saved') })),
            (err: Error) => setMessage({ text: err.message, error: true })
          )
        }}
      >
        {(['start', 'end'] as const).map((part) => (
          <label key={part}>
            {rt(`skip.${part}`)}
            <input type="number" min={0} max={600} required value={skips[part]} onChange={(e) => setSkips({ ...skips, [part]: Math.round(Number(e.target.value)) })} />
          </label>
        ))}
        <p className="muted">{rt('skip.help')}</p>
        <div className="actions">
          <button className="primary" type="submit">
            {t('common.save')}
          </button>
        </div>
        {message && (
          <p className={message.error ? 'error' : undefined} role={message.error ? 'alert' : 'status'}>
            {message.text}
          </p>
        )}
      </form>
    </details>
  )
}
