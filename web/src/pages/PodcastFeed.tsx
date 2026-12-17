import { Rss } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { api } from '../tools/api'

interface Feed {
  id: string
  holdingId: string
  lastUsedAt: string | null
}

/** Makes a private podcast feed of an audiobook, for listening in any podcast app. */
export function PodcastFeed({ workId, holdingId }: { workId: string; holdingId: string }) {
  const [open, setOpen] = useState(false)
  const [feeds, setFeeds] = useState<Feed[] | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () =>
    api<{ feeds: Feed[] }>(`/works/${workId}/feeds`).then(
      (r) => setFeeds(r.feeds.filter((f) => f.holdingId === holdingId)),
      (e: Error) => setError(e.message)
    )
  useEffect(() => {
    if (open) void load()
  }, [open])

  const run = (fn: () => Promise<void>) => fn().catch((e: Error) => setError(e.message))
  return (
    <>
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <Rss size={16} aria-hidden="true" /> {t('feed.button')}
      </button>
      {open && (
        <div className="panel feed-panel">
          <p className="muted">{t('feed.help')}</p>
          {url && (
            <p>
              <input readOnly value={url} aria-label={t('feed.address')} onFocus={(e) => e.target.select()} size={48} />{' '}
              <button onClick={() => void navigator.clipboard?.writeText(url)}>{t('feed.copy')}</button>
              <br />
              <span className="muted">{t('feed.once')}</span>
            </p>
          )}
          {!url && (
            <button
              className="primary"
              onClick={() =>
                run(async () => {
                  const r = await api<{ url: string }>(`/works/${workId}/feeds`, 'POST', { holdingId })
                  setUrl(r.url)
                  await load()
                })
              }
            >
              {t('feed.make')}
            </button>
          )}
          {!!feeds?.length && (
            <ul>
              {feeds.map((f) => (
                <li key={f.id}>
                  {f.lastUsedAt ? t('feed.used', { when: new Date(f.lastUsedAt).toLocaleString() }) : t('feed.unused')}{' '}
                  <button
                    onClick={() =>
                      run(async () => {
                        await api(`/feeds/${f.id}`, 'DELETE')
                        setUrl(null)
                        await load()
                      })
                    }
                  >
                    {t('feed.stop')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="error">{error}</p>}
        </div>
      )}
    </>
  )
}
