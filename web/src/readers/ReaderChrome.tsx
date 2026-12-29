import { ChevronDown, ChevronUp } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '../i18n'
import { rt } from '../lib/readingText'
import { href } from '../router'
import { ComfortMenu, type Turn } from './ComfortMenu'
import { ReaderClock } from './ReaderClock'
import { onToggleBar } from './taps'
import { SoundsButton } from './SoundsButton'
import { Warmth } from './Warmth'
import './reader-bar.css'

/** Top bar shared by the readers: back, title, then reader-specific controls. */
export function ReaderChrome({ workId, title, children, status, onTurn, place, pictures }: { workId: string; title: string; children?: ReactNode; status?: ReactNode; onTurn?: Turn; place?: unknown; pictures?: boolean }) {
  // Put away, the bar keeps what was typed in it; only the page is left on the screen.
  const [away, setAway] = useState(false)
  const show = useRef<HTMLButtonElement>(null)
  const hide = useRef<HTMLButtonElement>(null)
  const was = useRef(false)
  useEffect(() => onToggleBar(() => setAway((a) => !a)), [])
  useEffect(() => {
    if (away) show.current?.focus()
    else if (was.current) hide.current?.focus()
    was.current = away
    if (!away) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setAway(false)
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [away])
  return (
    <>
      {away && (
        <button ref={show} type="button" className="reader-show-bar" aria-label={rt('bar.show')} title={rt('bar.show')} onClick={() => setAway(false)}>
          <ChevronDown size={18} aria-hidden="true" />
        </button>
      )}
      <header className="reader-bar" hidden={away}>
        <a className="button" href={href.work(workId)} aria-label={t('reader.back')}>
          ←
        </a>
        <span className="reader-title">{title}</span>
        <div className="reader-tools">{children}</div>
        {onTurn && <ComfortMenu onTurn={onTurn} place={place} pictures={pictures} />}
        <SoundsButton />
        <ReaderClock />
        <Warmth />
        <button ref={hide} type="button" className="reader-hide-bar" aria-label={rt('bar.hide')} title={rt('bar.hide')} onClick={() => setAway(true)}>
          <ChevronUp size={18} aria-hidden="true" />
        </button>
        {status && (
          <span className="reader-status" aria-live="polite">
            {status}
          </span>
        )}
      </header>
    </>
  )
}
