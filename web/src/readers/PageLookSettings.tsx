import { t, type StringKey } from '../i18n'
import { rt } from '../lib/readingText'
import { canPaintStarts } from './wordStarts'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { cleanLook, DEFAULT_LOOK, lookFor, PAGE_COLOURS, PAGE_MARGINS, PAGE_THEMES, withBookLook, type PageLook } from './pageLook'
import './pageLook.css'

/** Page theme, margins and text layout: for every book, or just the one that is open. */
export function PageLookSettings({ workId }: { workId: string }) {
  const prefs = useReaderPrefs()
  const own = workId in prefs.pageBooks
  const value = own ? lookFor(prefs, workId) : { ...DEFAULT_LOOK, ...cleanLook(prefs.page) }
  const change = (patch: Partial<PageLook>) =>
    own
      ? setReaderPrefs({ pageBooks: withBookLook(prefs.pageBooks, workId, { ...cleanLook(prefs.pageBooks[workId]), ...patch }) })
      : setReaderPrefs({ page: { ...cleanLook(prefs.page), ...patch } })
  const reset = () => (own ? setReaderPrefs({ pageBooks: withBookLook(prefs.pageBooks, workId, {}) }) : setReaderPrefs({ page: {} }))

  return (
    <div className="settings page-look">
      <label className="page-look-check">
        <input type="checkbox" checked={own} onChange={(e) => setReaderPrefs({ pageBooks: withBookLook(prefs.pageBooks, workId, e.target.checked ? {} : null) })} />
        {t('pageLook.thisBook')}
      </label>
      <fieldset>
        <legend>{t('pageLook.theme')}</legend>
        <div className="page-themes">
          {PAGE_THEMES.map((theme) => (
            <label key={theme} className="page-theme">
              <input type="radio" name="page-theme" checked={value.theme === theme} onChange={() => change({ theme })} />
              <span className="page-swatch" aria-hidden="true" style={theme === 'app' ? undefined : { background: PAGE_COLOURS[theme].bg, color: PAGE_COLOURS[theme].text }}>
                Aa
              </span>
              <span>{t(`pageLook.theme.${theme}` as StringKey)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label>
        {t('pageLook.margins')}
        <select value={value.margins} onChange={(e) => change({ margins: e.target.value as PageLook['margins'] })}>
          {PAGE_MARGINS.map((m) => (
            <option key={m} value={m}>
              {t(`pageLook.margins.${m}` as StringKey)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('pageLook.columns')}
        <select value={value.columns} onChange={(e) => change({ columns: e.target.value === '1' ? 1 : 2 })}>
          <option value={1}>{t('pageLook.columns.one')}</option>
          <option value={2}>{t('pageLook.columns.two')}</option>
        </select>
      </label>
      <label className="page-look-check">
        <input type="checkbox" checked={value.justify} onChange={(e) => change({ justify: e.target.checked })} />
        {t('pageLook.justify')}
      </label>
      <label className="page-look-check">
        <input type="checkbox" checked={value.hyphenate} onChange={(e) => change({ hyphenate: e.target.checked })} />
        {t('pageLook.hyphenate')}
      </label>
      {canPaintStarts() && (
        <label className="page-look-check" title={rt('starts.help')}>
          <input type="checkbox" checked={value.starts} onChange={(e) => change({ starts: e.target.checked })} />
          {rt('starts.label')}
        </label>
      )}
      <button type="button" onClick={reset}>
        {t(own ? 'pageLook.resetBook' : 'pageLook.reset')}
      </button>
    </div>
  )
}
