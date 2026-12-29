import type { WorkSummary } from '@biblionox/api-client'
import { Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Cover } from '../components/WorkCard'
import { useApp } from '../context'
import { t } from '../i18n'
import { wt } from '../lib/wishText'
import { readingFeatures } from '../readers/LookupPanel'
import { href } from '../router'
import { api } from '../tools/api'
import './wish.css'

/** Books of the library that fit what someone says they feel like. Only shown where an AI service is set up. */
export function WishFor() {
  const { client } = useApp()
  const [able, setAble] = useState(false)
  const [open, setOpen] = useState(false)
  const [wish, setWish] = useState('')
  const [found, setFound] = useState<{ work: WorkSummary; why: string }[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const stop = useRef<AbortController | null>(null)
  useEffect(() => {
    let gone = false
    void readingFeatures(client).then((f) => !gone && setAble(!!f?.guide))
    return () => {
      gone = true
      stop.current?.abort()
    }
  }, [client])
  if (!able) return null

  async function ask() {
    const mine = (stop.current = new AbortController())
    setBusy(true)
    setError(null)
    setFound(null)
    try {
      const { books } = await api<{ books: { work: WorkSummary; why: string }[] }>('/library/wish', 'POST', { wish: wish.trim() }, mine.signal)
      if (!mine.signal.aborted) setFound(books)
    } catch (e) {
      if (!mine.signal.aborted) setError((e as Error).message)
    }
    if (stop.current === mine) setBusy(false)
  }
  const close = () => {
    stop.current?.abort()
    setOpen(false)
    button.current?.focus()
  }

  return (
    <>
      <button type="button" ref={button} aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        <Sparkles size={16} aria-hidden="true" /> {wt('wish.button')}
      </button>
      {open && (
        <section className="pick-panel" aria-label={wt('wish.title')} onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), close())}>
          <form
            className="wish-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (wish.trim() && !busy) void ask()
            }}
          >
            <label htmlFor="wish">{wt('wish.label')}</label>
            <input id="wish" autoFocus maxLength={500} value={wish} placeholder={wt('wish.hint')} onChange={(e) => setWish(e.target.value)} />
            <button type="submit" className="primary" disabled={busy || !wish.trim()}>
              {wt('wish.find')}
            </button>
          </form>
          <div aria-live="polite" aria-busy={busy}>
            {busy && <p>{wt('wish.looking')}</p>}
            {error && <p className="error">{t('error.generic', { message: error })}</p>}
            {found?.length === 0 && <p>{wt('wish.none')}</p>}
            {!!found?.length && (
              <ul className="wish-found">
                {found.map(({ work, why }) => (
                  <li key={work.id}>
                    <a href={href.work(work.id)}>
                      <Cover work={work} />
                      <span>
                        <strong>{work.title}</strong>
                        {work.contributors.length > 0 && <span className="card-by">{work.contributors.map((c) => c.name).join(', ')}</span>}
                        <span>{why}</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <p className="muted small">{wt('wish.privacy')}</p>
          <div className="pick-actions">
            <button type="button" onClick={close}>
              {t('pick.close')}
            </button>
          </div>
        </section>
      )}
    </>
  )
}
