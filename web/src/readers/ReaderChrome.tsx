import type { ReactNode } from 'react'
import { t } from '../i18n'
import { href } from '../router'
import { SoundsButton } from './SoundsButton'

/** Top bar shared by the readers: back, title, then reader-specific controls. */
export function ReaderChrome({ workId, title, children, status }: { workId: string; title: string; children?: ReactNode; status?: ReactNode }) {
  return (
    <header className="reader-bar">
      <a className="button" href={href.work(workId)} aria-label={t('reader.back')}>
        ←
      </a>
      <span className="reader-title">{title}</span>
      <div className="reader-tools">{children}</div>
      <SoundsButton />
      {status && (
        <span className="reader-status" aria-live="polite">
          {status}
        </span>
      )}
    </header>
  )
}
