import { color, readableAccent, type Theme } from '@biblionox/ui'
import type { MenuLook } from '../components/Sidebar'
import { ThemeChoices } from '../components/ThemeMenu'
import { t, type StringKey } from '../i18n'
import { LookPicker } from '../looks/LookPicker'
import type { Look } from '../looks/looks'
import { NightTheme } from './NightTheme'
import { CHOICES, setAppearance, useAppearance, USUAL, type Appearance } from './store'
import { a } from './text'

function Choice<K extends keyof typeof CHOICES>({ of, value }: { of: K; value: Appearance[K] }) {
  return (
    <fieldset className="look-choice">
      <legend>{a(`${of}.label` as never)}</legend>
      <div className="look-options">
        {CHOICES[of].map((v) => (
          <label key={v}>
            <input type="radio" name={`look-${of}`} checked={v === value} onChange={() => setAppearance({ [of]: v })} /> {a(`${of}.${v}` as never)}
          </label>
        ))}
      </div>
      <p className="muted small">{a(`${of}.help` as never)}</p>
    </fieldset>
  )
}

interface Props {
  theme: Theme
  onTheme: (t: Theme) => void
  look: Look
  onLook: (l: Look) => void
  menu: MenuLook
  onMenu: (m: MenuLook) => void
}

/** Everything about how the app looks on this screen, in one place. */
export function AppearancePage({ theme, onTheme, look, onLook, menu, onMenu }: Props) {
  const now = useAppearance()
  const adjusted = now.accent && readableAccent(now.accent, theme).changed
  return (
    <>
      <h1>{t('nav.appearance')}</h1>
      <div className="prefs look-page">
        <p className="muted">{a('intro')}</p>
        <section>
          <h2>{t('look.label')}</h2>
          <LookPicker name="look-whole" look={look} onLook={onLook} />
        </section>
        <section aria-labelledby="look-theme">
          <h2 id="look-theme">{t('theme.label')}</h2>
          <div className="theme-list theme-grid" role="radiogroup" aria-labelledby="look-theme">
            <ThemeChoices name="look-theme" theme={theme} onTheme={onTheme} />
          </div>
          <NightTheme />
        </section>
        <section aria-labelledby="look-accent">
          <h2 id="look-accent">{a('accent')}</h2>
          <div className="look-options">
            <label>
              <input type="color" value={now.accent ?? color[theme].accent.toLowerCase()} onChange={(e) => setAppearance({ accent: e.target.value })} /> {a('accent.own')}
            </label>
            <button type="button" disabled={!now.accent} onClick={() => setAppearance({ accent: null })}>
              {a('accent.reset')}
            </button>
          </div>
          <p className="muted small" role="status">
            {a(adjusted ? 'accent.adjusted' : 'accent.help', { theme: t(`theme.${theme}` as StringKey) })}
          </p>
        </section>
        <Choice of="accentFrom" value={now.accentFrom} />
        <Choice of="text" value={now.text} />
        <Choice of="density" value={now.density} />
        <Choice of="labels" value={now.labels} />
        <Choice of="motion" value={now.motion} />
        <fieldset className="look-choice">
          <legend>{a('menu.label')}</legend>
          <div className="look-options">
            {(['full', 'icons', 'hidden'] as const).map((v) => (
              <label key={v}>
                <input type="radio" name="look-menu" checked={menu === v} onChange={() => onMenu(v)} /> {a(`menu.${v}`)}
              </label>
            ))}
          </div>
          <p className="muted small">{a('menu.help')}</p>
        </fieldset>
        <p>
          <button type="button" onClick={() => setAppearance(USUAL)}>
            {a('reset')}
          </button>
        </p>
      </div>
    </>
  )
}
