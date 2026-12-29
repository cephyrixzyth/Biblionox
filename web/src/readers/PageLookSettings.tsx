import { t, type StringKey } from '../i18n'
import { cft } from '../lib/comfortText'
import { rt } from '../lib/readingText'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { CHINESE } from './chinese'
import { MAX_CLEAN_UP } from './cleanUp'
import { HARD_LEVELS, type HardLevel } from './hardWords'
import { readingFeatures } from './LookupPanel'
import { canPaintStarts } from './wordStarts'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { cleanLook, DEFAULT_LOOK, lookFor, PAGE_MARGINS, PAGE_TEXTURES, PAGE_THEMES, PAGE_TURNS, pageColours, readable, SPACING, withBookLook, WRITING, type PageLook } from './pageLook'
import './pageLook.css'
import './comfort.css'

/** Page theme, margins and text layout: for every book, or just the one that is open. */
export function PageLookSettings({ workId }: { workId: string }) {
  const prefs = useReaderPrefs()
  const own = workId in prefs.pageBooks
  const { client } = useApp()
  // Hints come from the server's dictionaries, so without one there is nothing to switch on.
  const [dictionaries, setDictionaries] = useState(false)
  useEffect(() => void readingFeatures(client).then((f) => setDictionaries(!!f?.dictionaries.length)), [client])
  const value = own ? lookFor(prefs, workId) : { ...DEFAULT_LOOK, ...cleanLook(prefs.page) }
  const change = (patch: Partial<PageLook>) =>
    own
      ? setReaderPrefs({ pageBooks: withBookLook(prefs.pageBooks, workId, { ...cleanLook(prefs.pageBooks[workId]), ...patch }) })
      : setReaderPrefs({ page: { ...cleanLook(prefs.page), ...patch } })
  const reset = () => (own ? setReaderPrefs({ pageBooks: withBookLook(prefs.pageBooks, workId, {}) }) : setReaderPrefs({ page: {} }))

  const swatch = (theme: Exclude<PageLook['theme'], 'app'>) => {
    const c = pageColours({ ...value, theme })
    return { background: c.bg, color: c.text }
  }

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
              <span className="page-swatch" aria-hidden="true" style={theme === 'app' ? undefined : swatch(theme)}>
                Aa
              </span>
              <span>{theme === 'own' ? cft('own') : t(`pageLook.theme.${theme}` as StringKey)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {value.theme === 'own' && (
        <div className="page-own">
          {(['ownBg', 'ownText'] as const).map((key) => (
            <label key={key}>
              {cft(key === 'ownBg' ? 'own.bg' : 'own.text')}
              <input type="color" value={value[key]} onChange={(e) => change({ [key]: e.target.value })} />
            </label>
          ))}
          {!readable(value.ownBg, value.ownText) && (
            <p className="error" role="alert">
              {cft('own.hard')}
            </p>
          )}
        </div>
      )}
      {(['letters', 'words'] as const).map((key) => (
        <label key={key}>
          {cft(key)}
          <input type="range" min={0} max={SPACING[key]} step={SPACING[key] / 10} value={value[key]} onChange={(e) => change({ [key]: Number(e.target.value) })} />
        </label>
      ))}
      <label className="page-look-check">
        <input type="checkbox" checked={value.paragraphs === null} onChange={(e) => change({ paragraphs: e.target.checked ? null : 1 })} />
        {cft('paragraphs.own')}
      </label>
      {value.paragraphs !== null && (
        <label>
          {cft('paragraphs')}
          <input type="range" min={0} max={SPACING.paragraphs} step={0.25} value={value.paragraphs} onChange={(e) => change({ paragraphs: Number(e.target.value) })} />
        </label>
      )}
      <label>
        {cft('texture')}
        <select value={value.texture} onChange={(e) => change({ texture: e.target.value as PageLook['texture'] })}>
          {PAGE_TEXTURES.map((x) => (
            <option key={x} value={x}>
              {cft(`texture.${x}`)}
            </option>
          ))}
        </select>
      </label>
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
      <label>
        {cft('turn')}
        <select value={value.turn} onChange={(e) => change({ turn: e.target.value as PageLook['turn'] })}>
          {PAGE_TURNS.map((x) => (
            <option key={x} value={x}>
              {cft(`turn.${x}`)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {cft('writing')}
        <select value={value.writing} onChange={(e) => change({ writing: e.target.value as PageLook['writing'] })}>
          {WRITING.map((x) => (
            <option key={x} value={x}>
              {cft(`writing.${x}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="page-look-check">
        <input type="checkbox" checked={value.readings} onChange={(e) => change({ readings: e.target.checked })} />
        {cft('readings')}
      </label>
      <label>
        {cft('chinese')}
        <select value={value.chinese} onChange={(e) => change({ chinese: e.target.value as PageLook['chinese'] })}>
          {CHINESE.map((x) => (
            <option key={x} value={x}>
              {cft(`chinese.${x}`)}
            </option>
          ))}
        </select>
      </label>
      {canPaintStarts() && (
        <label className="page-look-check" title={rt('starts.help')}>
          <input type="checkbox" checked={value.starts} onChange={(e) => change({ starts: e.target.checked })} />
          {rt('starts.label')}
        </label>
      )}
      {canPaintStarts() && dictionaries && (
        <>
          <label>
            {rt('hard.label')}
            <select value={value.hard} onChange={(e) => change({ hard: Number(e.target.value) as HardLevel })}>
              {HARD_LEVELS.map((x) => (
                <option key={x} value={x}>
                  {rt(`hard.${x}`)}
                </option>
              ))}
            </select>
          </label>
          {value.hard > 0 && <p className="muted small">{rt('hard.help')}</p>}
        </>
      )}
      <CleanUp value={value.hide} onChange={(hide) => change({ hide })} />
      <button type="button" onClick={reset}>
        {t(own ? 'pageLook.resetBook' : 'pageLook.reset')}
      </button>
    </div>
  )
}

/** The words whose paragraphs are left out. Taken over once the box is left, so the page doesn't jump at every letter. */
function CleanUp({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <>
      <label>
        {rt('hide.label')}
        <textarea rows={3} maxLength={MAX_CLEAN_UP} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && onChange(text)} />
      </label>
      <p className="muted small">{rt('hide.help')}</p>
    </>
  )
}
