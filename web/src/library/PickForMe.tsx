import type { PickReason, WorkRules, WorkSummary } from '@biblionox/api-client'
import { Shuffle } from 'lucide-react'
import { useRef, useState } from 'react'
import { Cover } from '../components/WorkCard'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { href } from '../router'
import './pick.css'

/** Offers one book from whatever the page is filtered to, for someone who can't decide. */
export function PickForMe({ rules }: { rules: WorkRules }) {
  const { client } = useApp()
  const [shown, setShown] = useState<{ work: WorkSummary | null; reason?: PickReason } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const offered = useRef<string[]>([])
  const button = useRef<HTMLButtonElement>(null)

  async function pick() {
    setBusy(true)
    setError(null)
    try {
      const next = await client.pickWork(rules, offered.current.slice(-100))
      if (next.work) offered.current = [...offered.current.filter((id) => id !== next.work!.id), next.work.id]
      setShown(next)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const close = () => {
    setShown(null)
    button.current?.focus()
  }

  const work = shown?.work
  const reason = shown?.reason
  return (
    <>
      <button type="button" ref={button} onClick={pick} disabled={busy}>
        <Shuffle size={16} aria-hidden="true" /> {t('pick.button')}
      </button>
      {(shown || error) && (
        <section className="pick-panel" aria-label={t('pick.title')} onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), close())}>
          <div aria-live="polite">
            {error && <p className="error">{t('error.generic', { message: error })}</p>}
            {shown && !work && <p>{t('pick.none')}</p>}
            {work && (
              // Keyed by the book, so each new one comes in afresh.
              <div className="pick-book" key={work.id}>
                <Cover work={work} />
                <div>
                  <p className="card-title">{work.title}</p>
                  {work.contributors.length > 0 && <p className="card-by">{work.contributors.map((c) => c.name).join(', ')}</p>}
                  {reason && <p className="muted">{t(`pick.reason.${reason.code}` as StringKey, reason.code === 'series' ? { series: reason.series } : {})}</p>}
                </div>
              </div>
            )}
          </div>
          <div className="pick-actions">
            {work && (
              <>
                <a className="button primary" href={href.work(work.id)}>
                  {t('pick.open')}
                </a>
                <button type="button" onClick={pick} disabled={busy}>
                  {t('pick.another')}
                </button>
              </>
            )}
            <button type="button" onClick={close}>
              {t('pick.close')}
            </button>
          </div>
        </section>
      )}
    </>
  )
}
