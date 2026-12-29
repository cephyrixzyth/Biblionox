import type { ReaderFontInfo, ReadingFeatures } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { available, currentLocale, saveLocale, t, type StringKey } from '../i18n'
import { forgetFonts } from '../lib/fonts'
import { comboOf, DEFAULT_KEYS, keyLabel, READER_ACTIONS, setReaderPrefs, useReaderPrefs, type ReaderAction } from '../lib/prefs'
import { sit } from '../lib/sittingText'
import { ev } from '../lib/eveningText'
import { RATING_SCALES, type RatingScale } from '../journal/ratingScale'
import { own, type OwnKey } from '../lib/ownText'
import { rt } from '../lib/readingText'
import { readingFeatures } from '../readers/LookupPanel'
import { deviceVoices } from '../readers/readaloud'
import { TapSettings } from './TapSettings'

/** Changes language: saved here and on the server, then the page is drawn again in it. */
export async function changeLanguage(client: ReturnType<typeof useApp>['client'], code: string) {
  saveLocale(code)
  await client.savePreferences({ locale: code }).catch(() => undefined)
  window.location.reload()
}

export function PreferencesPage() {
  const { client } = useApp()
  const prefs = useReaderPrefs()
  const [features, setFeatures] = useState<ReadingFeatures | null>(null)
  const [fonts, setFonts] = useState<ReaderFontInfo[]>([])
  const [fontName, setFontName] = useState('')
  const [fontFile, setFontFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [capturing, setCapturing] = useState<ReaderAction | null>(null)

  useEffect(() => {
    void readingFeatures(client).then(setFeatures)
    client.fonts().then((r) => setFonts(r.fonts), () => undefined)
  }, [client])

  // Waiting for a key to bind: the next key press (other than a lone modifier) is taken.
  useEffect(() => {
    if (!capturing) return
    const onKey = (e: KeyboardEvent) => {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key !== 'Tab') {
        const combo = comboOf(e)
        // A key does one thing: take it off any other action.
        const keys = Object.fromEntries(READER_ACTIONS.map((a) => [a, prefs.keys[a].filter((k) => k !== combo)])) as Record<ReaderAction, string[]>
        keys[capturing] = [...keys[capturing], combo]
        setReaderPrefs({ keys })
      }
      setCapturing(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capturing, prefs.keys])

  async function addFont() {
    if (!fontFile) return
    setError(null)
    try {
      const family = fontName.trim() || fontFile.name.replace(/\.[^.]+$/, '')
      await client.uploadFont(family, await fontFile.arrayBuffer())
      forgetFonts()
      setFonts((await client.fonts()).fonts)
      setFontName('')
      setFontFile(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const voices = prefs.readAloud.engine === 'server' ? (features?.speech?.voices ?? []).map((v) => ({ id: v, label: v })) : deviceVoices()

  return (
    <div className="prefs">
      {error && <p className="error">{t('error.generic', { message: error })}</p>}

      <section aria-labelledby="prefs-language">
        <h2 id="prefs-language">{t('prefs.language')}</h2>
        <label>
          {t('prefs.languageLabel')}{' '}
          <select value={currentLocale()} onChange={(e) => void changeLanguage(client, e.target.value)}>
            {available().map((l) => (
              <option key={l.code} value={l.code} lang={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <p className="muted small">{t('prefs.languageHelp')}</p>
      </section>

      <section aria-labelledby="prefs-screen">
        <h2 id="prefs-screen">{t('prefs.screen')}</h2>
        <label>
          <input type="checkbox" checked={prefs.eink} onChange={(e) => setReaderPrefs({ eink: e.target.checked })} /> {t('prefs.eink')}
        </label>
        <p className="muted small">{t('prefs.einkHelp')}</p>
        <label>
          {t('prefs.einkRefresh')}{' '}
          <select value={prefs.einkRefreshEvery} disabled={!prefs.eink} onChange={(e) => setReaderPrefs({ einkRefreshEvery: Number(e.target.value) })}>
            <option value={0}>{t('prefs.never')}</option>
            {[1, 3, 5, 10, 20].map((n) => (
              <option key={n} value={n}>
                {t('prefs.everyPages', { count: n })}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={prefs.blurCovers} onChange={(e) => setReaderPrefs({ blurCovers: e.target.checked })} /> {rt('blur.label')}
        </label>
        <p className="muted small">{rt('blur.help')}</p>
      </section>

      <section aria-labelledby="prefs-opening">
        <h2 id="prefs-opening">{ev('opening')}</h2>
        <label>
          <input type="checkbox" checked={prefs.openLast} onChange={(e) => setReaderPrefs({ openLast: e.target.checked })} /> {ev('openLast')}
        </label>
      </section>

      <section aria-labelledby="prefs-sitting">
        <h2 id="prefs-sitting">{sit('pref.heading')}</h2>
        <label>
          <input type="checkbox" checked={prefs.sittingNote} onChange={(e) => setReaderPrefs({ sittingNote: e.target.checked })} /> {sit('pref.show')}
        </label>
      </section>

      <section aria-labelledby="prefs-ratings">
        <h2 id="prefs-ratings">{own('scale')}</h2>
        <label>
          {own('scale.show')}{' '}
          <select value={prefs.ratingScale} onChange={(e) => setReaderPrefs({ ratingScale: e.target.value as RatingScale })}>
            {RATING_SCALES.map((r) => (
              <option key={r} value={r}>
                {own(`scale.${r}` as OwnKey)}
              </option>
            ))}
          </select>
        </label>
      </section>
      <section aria-labelledby="prefs-ruler">
        <h2 id="prefs-ruler">{t('ruler.label')}</h2>
        <label>
          <input type="checkbox" checked={prefs.ruler.on} onChange={(e) => setReaderPrefs({ ruler: { ...prefs.ruler, on: e.target.checked } })} /> {t('prefs.rulerOn')}
        </label>
        <label>
          {t('prefs.rulerLines', { count: prefs.ruler.lines })}{' '}
          <input type="range" min={1} max={6} value={prefs.ruler.lines} onChange={(e) => setReaderPrefs({ ruler: { ...prefs.ruler, lines: Number(e.target.value) } })} />
        </label>
        <label>
          {t('prefs.rulerDim')}{' '}
          <input type="range" min={0.1} max={0.85} step={0.05} value={prefs.ruler.dim} onChange={(e) => setReaderPrefs({ ruler: { ...prefs.ruler, dim: Number(e.target.value) } })} />
        </label>
      </section>

      <section aria-labelledby="prefs-readaloud">
        <h2 id="prefs-readaloud">{t('readaloud.toggle')}</h2>
        {features?.speech && (
          <label>
            {t('readaloud.engine')}{' '}
            <select value={prefs.readAloud.engine} onChange={(e) => setReaderPrefs({ readAloud: { ...prefs.readAloud, engine: e.target.value as 'device' | 'server', voice: null } })}>
              <option value="device">{t('readaloud.device')}</option>
              <option value="server">{t('readaloud.server')}</option>
            </select>
          </label>
        )}
        <label>
          {t('readaloud.voice')}{' '}
          <select value={prefs.readAloud.voice ?? ''} onChange={(e) => setReaderPrefs({ readAloud: { ...prefs.readAloud, voice: e.target.value || null } })}>
            <option value="">{t('readaloud.defaultVoice')}</option>
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('readaloud.speed', { speed: prefs.readAloud.rate.toFixed(1) })}{' '}
          <input type="range" min={0.5} max={2.5} step={0.1} value={prefs.readAloud.rate} onChange={(e) => setReaderPrefs({ readAloud: { ...prefs.readAloud, rate: Number(e.target.value) } })} />
        </label>
      </section>

      {features?.translate && (
        <section aria-labelledby="prefs-translate">
          <h2 id="prefs-translate">{t('reader.translate')}</h2>
          <label>
            {t('lookup.into')}{' '}
            <select value={prefs.translateTo ?? ''} onChange={(e) => setReaderPrefs({ translateTo: e.target.value || null })}>
              <option value="">{t('prefs.translateDefault')}</option>
              {features.translate.languages.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        </section>
      )}

      <section aria-labelledby="prefs-fonts">
        <h2 id="prefs-fonts">{t('prefs.fonts')}</h2>
        <p className="muted small">{t('prefs.fontsHelp')}</p>
        <ul className="plain">
          {fonts.map((f) => (
            <li key={f.id} className="row">
              <span style={{ flex: 1 }}>
                {f.family} <span className="muted small">({f.format.toUpperCase()})</span>
              </span>
              <button
                onClick={() =>
                  void client.deleteFont(f.id).then(
                    () => {
                      forgetFonts()
                      setFonts((l) => l.filter((x) => x.id !== f.id))
                    },
                    (e: Error) => setError(e.message)
                  )
                }
              >
                {t('prefs.remove')}
              </button>
            </li>
          ))}
        </ul>
        <div className="row">
          <input type="file" accept=".woff2,.woff,.ttf,.otf,font/*" aria-label={t('prefs.fontFile')} onChange={(e) => setFontFile(e.target.files?.[0] ?? null)} />
          <input type="text" placeholder={t('prefs.fontName')} aria-label={t('prefs.fontName')} value={fontName} onChange={(e) => setFontName(e.target.value)} />
          <button onClick={() => void addFont()} disabled={!fontFile}>
            {t('prefs.addFont')}
          </button>
        </div>
      </section>

      <TapSettings />

      <section aria-labelledby="prefs-keys">
        <h2 id="prefs-keys">{t('prefs.keys')}</h2>
        <p className="muted small">{t('prefs.keysHelp')}</p>
        <table>
          <tbody>
            {READER_ACTIONS.map((a) => (
              <tr key={a}>
                <td>{t(`keys.${a}` as StringKey)}</td>
                <td>
                  <span className="row" style={{ flexWrap: 'wrap' }}>
                    {prefs.keys[a].map((k) => (
                      <span key={k} className="key-chip">
                        <kbd>{keyLabel(k)}</kbd>
                        <button aria-label={t('prefs.removeKey', { key: keyLabel(k) })} onClick={() => setReaderPrefs({ keys: { ...prefs.keys, [a]: prefs.keys[a].filter((x) => x !== k) } })}>
                          ×
                        </button>
                      </span>
                    ))}
                    <button onClick={() => setCapturing(a)} aria-pressed={capturing === a}>
                      {capturing === a ? t('prefs.pressKey') : t('prefs.addKey')}
                    </button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div>
          <button onClick={() => setReaderPrefs({ keys: DEFAULT_KEYS })}>{t('prefs.resetKeys')}</button>
        </div>
      </section>
    </div>
  )
}
