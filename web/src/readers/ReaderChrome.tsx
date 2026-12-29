import type { ReactNode } from 'react'
import { t } from '../i18n'
import { href } from '../router'
import { ComfortMenu, type Turn } from './ComfortMenu'
import { ReaderClock } from './ReaderClock'
import { SoundsButton } from './SoundsButton'
import { Warmth } from './Warmth'

/** Top bar shared by the readers: back, title, then reader-specific controls. */
export function ReaderChrome({ workId, title, children, status, onTurn, place, pictures }: { workId: string; title: string; children?: ReactNode; status?: ReactNode; onTurn?: Turn; place?: unknown; pictures?: boolean }) {
  return (
    <header className="reader-bar">
      <a className="button" href={href.work(workId)} aria-label={t('reader.back')}>
        ←
      </a>
      <span className="reader-title">{title}</span>
      <div className="reader-tools">{children}</div>
      {onTurn && <ComfortMenu onTurn={onTurn} place={place} pictures={pictures} />}
      <SoundsButton />
      <ReaderClock />
      <Warmth />
      {status && (
        <span className="reader-status" aria-live="polite">
          {status}
        </span>
      )}
    </header>
  )
}
