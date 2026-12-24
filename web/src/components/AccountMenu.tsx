import type { SessionUser } from '@biblionox/api-client'
import type { Theme } from '@biblionox/ui'
import { LogOut, Map as MapIcon, SlidersHorizontal, UserRound } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { t, type StringKey } from '../i18n'
import { href } from '../router'
import { THEMES } from '../theme'
import { offerTour } from '../tour/state'
import { partsFor } from '../tour/steps'
import { w } from '../tour/strings'

/** The person's button in the top bar: theme, their settings and signing out. */
export function AccountMenu({ user, theme, onTheme, onSignOut }: { user: SessionUser; theme: Theme; onTheme: (t: Theme) => void; onSignOut: () => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const name = user.username

  useEffect(() => {
    if (!open) return
    const away = (e: Event) => box.current && !box.current.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  return (
    <div className="account-menu" ref={box}>
      <button type="button" className="avatar-button" aria-expanded={open} aria-haspopup="true" aria-controls="account-menu" onClick={() => setOpen((o) => !o)} title={t('nav.accountMenu')}>
        <span className="avatar" aria-hidden="true">
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span className="sr">{t('nav.accountMenu')}</span>
      </button>
      {open && (
        <div id="account-menu" className="menu-pop" role="group" aria-label={t('nav.accountMenu')}>
          <p className="menu-name">
            <UserRound size={16} aria-hidden="true" /> {name}
          </p>
          <label className="theme">
            {t('theme.label')}
            <select value={theme} onChange={(e) => onTheme(e.target.value as Theme)}>
              {THEMES.map((th) => (
                <option key={th} value={th}>
                  {t(`theme.${th}` as StringKey)}
                </option>
              ))}
            </select>
          </label>
          <a className="menu-item" href={href.page('preferences')} onClick={() => setOpen(false)}>
            <SlidersHorizontal size={16} aria-hidden="true" /> {t('nav.preferences')}
          </a>
          <a className="menu-item" href={href.page('account')} onClick={() => setOpen(false)}>
            <UserRound size={16} aria-hidden="true" /> {t('nav.account')}
          </a>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setOpen(false)
              offerTour(partsFor(user.role))
            }}
          >
            <MapIcon size={16} aria-hidden="true" /> {w('menu.start')}
          </button>
          <button type="button" className="menu-item" onClick={onSignOut}>
            <LogOut size={16} aria-hidden="true" /> {t('login.signOut')}
          </button>
        </div>
      )}
    </div>
  )
}
