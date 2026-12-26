import { Check, ChevronDown, Palette } from 'lucide-react'
import { t, type StringKey } from '../i18n'
import { usePopup } from '../lib/popup'
import { swatch, THEMES, type Theme } from '../theme'

/** The theme button in the top bar: names the theme in use and lists the others. */
export function ThemeSwitcher({ theme, onTheme }: { theme: Theme; onTheme: (t: Theme) => void }) {
  const { open, setOpen, box } = usePopup()
  const name = (th: Theme) => t(`theme.${th}` as StringKey)
  return (
    <div className="popup theme-menu" ref={box}>
      <button type="button" className="bar-button" aria-expanded={open} aria-haspopup="true" aria-controls="theme-menu" onClick={() => setOpen((o) => !o)}>
        <Palette size={16} aria-hidden="true" />
        <span className="sr">{t('theme.label')}: </span>
        <span className="theme-name">{name(theme)}</span>
        <ChevronDown className="theme-chev" size={13} aria-hidden="true" />
      </button>
      {open && (
        <div id="theme-menu" className="menu-pop" role="group" aria-label={t('theme.label')}>
          {THEMES.map((th) => (
            <button
              key={th}
              type="button"
              className="menu-item"
              aria-pressed={th === theme}
              onClick={() => {
                onTheme(th)
                setOpen(false)
              }}
            >
              <span className="swatch-dot" style={{ background: swatch(th).accent, borderColor: swatch(th).bg }} aria-hidden="true" />
              {name(th)}
              {th === theme && <Check className="menu-check" size={15} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
