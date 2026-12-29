import type { Theme } from '@biblionox/ui'
import { t, type StringKey } from '../i18n'
import { ev } from '../lib/eveningText'
import { THEMES } from '../theme'
import { setNightTheme, useNightTheme } from './themeHours'
import '../readers/evening.css'

/** Another theme for the evening and night, changed to by the clock. */
export function NightTheme() {
  const night = useNightTheme()
  return (
    <div className="night-theme">
      <label>
        <input type="checkbox" checked={night.on} onChange={(e) => setNightTheme({ on: e.target.checked })} /> {ev('night')}
      </label>
      {night.on && (
        <div className="evening-hours">
          <label>
            {ev('night.theme')}
            <select value={night.theme} onChange={(e) => setNightTheme({ theme: e.target.value as Theme })}>
              {THEMES.map((th) => (
                <option key={th} value={th}>
                  {t(`theme.${th}` as StringKey)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {ev('from')}
            <input type="time" value={night.from} onChange={(e) => e.target.value && setNightTheme({ from: e.target.value })} />
          </label>
          <label>
            {ev('to')}
            <input type="time" value={night.to} onChange={(e) => e.target.value && setNightTheme({ to: e.target.value })} />
          </label>
        </div>
      )}
    </div>
  )
}
