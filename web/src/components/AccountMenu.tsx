import type { SessionUser } from '@biblionox/api-client'
import { LogOut, Map as MapIcon, SlidersHorizontal, UserRound } from 'lucide-react'
import { t } from '../i18n'
import { usePopup } from '../lib/popup'
import { href } from '../router'
import { offerTour } from '../tour/state'
import { partsFor } from '../tour/steps'
import { w } from '../tour/strings'

/** The person's button in the top bar: their settings and signing out. */
export function AccountMenu({ user, onSignOut }: { user: SessionUser; onSignOut: () => void }) {
  const { open, setOpen, box } = usePopup()
  const name = user.username

  return (
    <div className="popup account-menu" ref={box}>
      <button type="button" className="avatar-button" aria-expanded={open} aria-haspopup="true" aria-controls="account-menu" onClick={() => setOpen((o) => !o)} title={t('nav.accountMenu')}>
        <span className="avatar" aria-hidden="true">
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span className="sr">{t('nav.accountMenu')}: </span>
        <span className="account-name">{name}</span>
      </button>
      {open && (
        <div id="account-menu" className="menu-pop" role="group" aria-label={t('nav.accountMenu')}>
          <p className="menu-name">
            <UserRound size={16} aria-hidden="true" /> {name}
          </p>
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
