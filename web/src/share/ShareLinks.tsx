import { Link2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { OneTimeLink } from '../admin/OneTimeLink'
import { t } from '../i18n'
import { api } from '../tools/api'
import './shared.css'

interface ShareLink {
  id: string
  downloads: boolean
  expiresAt: string | null
  lastUsedAt: string | null
}
interface Answer {
  allowed: boolean
  downloads: boolean
  links: ShareLink[]
}

const DAYS = [1, 7, 30, 90] as const
const date = (iso: string) => new Date(iso).toLocaleDateString()

/** Links that show this book, or this shelf, to people without an account. Only there when an admin allows them. */
export function ShareLinks({ workId, shelfId }: { workId?: string; shelfId?: string }) {
  const [data, setData] = useState<Answer | null>(null)
  const [open, setOpen] = useState(false)
  const [days, setDays] = useState('7')
  const [downloads, setDownloads] = useState(false)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const query = workId ? `workId=${workId}` : `shelfId=${shelfId}`
  const load = () => api<Answer>(`/share-links?${query}`).then(setData)
  useEffect(() => {
    // A server that doesn't answer has no links to offer.
    load().catch(() => setData(null))
  }, [query])
  if (!data?.allowed) return null

  const run = (work: () => Promise<void>) => {
    setError(null)
    work().catch((e: Error) => setError(e.message))
  }
  const make = () =>
    run(async () => {
      const made = await api<{ url: string }>('/share-links', 'POST', { workId, shelfId, downloads: downloads && data.downloads && !!workId, days: days ? Number(days) : null })
      setUrl(made.url)
      await load()
    })
  const stop = (id: string) =>
    run(async () => {
      await api(`/share-links/${id}`, 'DELETE')
      setUrl(null)
      await load()
    })

  return (
    <div className="share-links">
      <button type="button" className="with-icon" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Link2 size={16} aria-hidden="true" /> {t('shareLink.button')}
      </button>
      {open && (
        <div className="panel">
          <p className="muted">
            {t('shareLink.help')} {t(workId ? 'shareLink.helpBook' : 'shareLink.helpShelf')}
          </p>
          <div className="share-links-new">
            <label>
              {t('shareLink.days')}{' '}
              <select value={days} onChange={(e) => setDays(e.target.value)}>
                {DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d === 1 ? t('shareLink.day1') : t('shareLink.dayN', { days: String(d) })}
                  </option>
                ))}
                <option value="">{t('shareLink.forever')}</option>
              </select>
            </label>
            {workId && data.downloads && (
              <label>
                <input type="checkbox" checked={downloads} onChange={(e) => setDownloads(e.target.checked)} /> {t('shareLink.files')}
              </label>
            )}
            <button type="button" className="primary" onClick={make}>
              {t('shareLink.make')}
            </button>
          </div>
          {url && <OneTimeLink key={url} url={url} help={t('shareLink.once')} />}
          {data.links.length > 0 && (
            <ul>
              {data.links.map((l) => (
                <li key={l.id}>
                  <span>
                    {[l.lastUsedAt ? t('shareLink.used', { when: date(l.lastUsedAt) }) : t('shareLink.unused'), l.expiresAt && t('shareLink.until', { when: date(l.expiresAt) }), l.downloads && t('shareLink.withFiles')].filter(Boolean).join(' · ')}
                  </span>
                  <button type="button" onClick={() => stop(l.id)}>
                    {t('shareLink.stop')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
