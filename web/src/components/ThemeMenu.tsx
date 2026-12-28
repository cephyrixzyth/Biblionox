import { color, type Theme } from '@biblionox/ui'
import { Palette, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { t, type StringKey } from '../i18n'
import { LookPicker } from '../looks/LookPicker'
import type { Look } from '../looks/looks'
import { href } from '../router'
import { THEMES } from '../theme'

/** The looks and the colour themes, behind a button in the top bar. Each theme shows as a few book spines in its own colours. */
export function ThemeMenu({ theme, onTheme, look, onLook }: { theme: Theme; onTheme: (t: Theme) => void; look: Look; onLook: (l: Look) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const name = t(`theme.${theme}` as StringKey)

  useEffect(() => {
    if (!open) return
    box.current?.querySelector<HTMLInputElement>('.look-list input:checked')?.focus()
    const away = (e: Event) => box.current && !box.current.contains(e.target as Node) && setOpen(false)
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return
      setOpen(false)
      button.current?.focus()
    }
    const list = box.current
    document.addEventListener('pointerdown', away)
    document.addEventListener('focusin', away)
    list?.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('focusin', away)
      list?.removeEventListener('keydown', key)
    }
  }, [open])

  return (
    <div className="theme-menu" ref={box}>
      <button ref={button} type="button" className="tool-button" aria-expanded={open} aria-controls="theme-list" aria-label={`${t('theme.label')}: ${name}`} onClick={() => setOpen((o) => !o)}>
        <Palette size={16} aria-hidden="true" />
        <span className="tool-label">{name}</span>
      </button>
      {open && (
        <div id="theme-list" className="menu-pop look-menu">
          <h2>{t('look.label')}</h2>
          <LookPicker name="look" look={look} onLook={onLook} />
          <h2>{t('look.colours')}</h2>
          <div className="theme-list" role="radiogroup" aria-label={t('theme.label')}>
            <ThemeChoices name="theme" theme={theme} onTheme={onTheme} />
          </div>
          <a className="menu-item" href={href.page('appearance')} onClick={() => setOpen(false)}>
            <SlidersHorizontal size={16} aria-hidden="true" /> {t('nav.appearance')}
          </a>
        </div>
      )}
    </div>
  )
}

/** Every theme as a choice, drawn as book spines in its colours. */
export function ThemeChoices({ name, theme, onTheme }: { name: string; theme: Theme; onTheme: (t: Theme) => void }) {
  return THEMES.map((id) => {
    const c = color[id]
    return (
      <label key={id}>
        <input type="radio" className="sr" name={name} value={id} checked={id === theme} onChange={() => onTheme(id)} />
        <span className="spines" aria-hidden="true" style={{ background: c.bg }}>
          {[c.accent, c.surface, c.muted, c.text, c.accent].map((fill, i) => (
            <i key={i} style={{ background: fill }} />
          ))}
        </span>
        {t(`theme.${id}` as StringKey)}
      </label>
    )
  })
}
