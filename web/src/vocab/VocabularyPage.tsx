import type { VocabularyWord, WordState } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { href } from '../router'

const STATES: WordState[] = ['new', 'learning', 'known']

/** Words saved from the readers, with how well each is known, and flashcard export. */
export function VocabularyPage() {
  const { client } = useApp()
  const [words, setWords] = useState<VocabularyWord[] | null>(null)
  const [state, setState] = useState<WordState | ''>('')
  const [q, setQ] = useState('')
  const [skipKnown, setSkipKnown] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(() => {
      client.vocabulary({ state: state || undefined, q: q || undefined }).then(
        (r) => !cancelled && setWords(r.words),
        (e: Error) => !cancelled && setError(e.message)
      )
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [client, state, q])

  async function setWordState(w: VocabularyWord, s: WordState) {
    setError(null)
    try {
      const updated = await client.updateWord(w.id, { state: s })
      setWords((l) => l?.map((x) => (x.id === w.id ? updated : x)) ?? null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function remove(w: VocabularyWord) {
    setError(null)
    try {
      await client.deleteWord(w.id)
      setWords((l) => l?.filter((x) => x.id !== w.id) ?? null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const exportState = skipKnown ? 'new,learning' : undefined

  return (
    <div className="prefs">
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      <p className="muted">{t('vocab.help')}</p>
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <input type="search" placeholder={t('vocab.search')} aria-label={t('vocab.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <label>
          {t('vocab.show')}{' '}
          <select value={state} onChange={(e) => setState(e.target.value as WordState | '')}>
            <option value="">{t('vocab.all')}</option>
            {STATES.map((s) => (
              <option key={s} value={s}>
                {t(`vocab.state.${s}` as StringKey)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <section aria-labelledby="vocab-export">
        <h2 id="vocab-export">{t('vocab.export')}</h2>
        <label>
          <input type="checkbox" checked={skipKnown} onChange={(e) => setSkipKnown(e.target.checked)} /> {t('vocab.skipKnown')}
        </label>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <a className="button" href={client.vocabularyExportUrl('apkg', { state: exportState })} download>
            {t('vocab.anki')}
          </a>
          <a className="button" href={client.vocabularyExportUrl('tsv', { state: exportState })} download>
            {t('vocab.ankiText')}
          </a>
          <a className="button" href={client.vocabularyExportUrl('csv', { state: exportState })} download>
            {t('vocab.csv')}
          </a>
        </div>
      </section>
      {words === null ? (
        <p aria-busy="true">{t('reader.loading')}</p>
      ) : words.length === 0 ? (
        <p className="muted">{t('vocab.empty')}</p>
      ) : (
        <table className="vocab-table">
          <thead>
            <tr>
              <th>{t('vocab.word')}</th>
              <th>{t('vocab.definition')}</th>
              <th>{t('vocab.context')}</th>
              <th>{t('vocab.state')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {words.map((w) => (
              <tr key={w.id}>
                <td>
                  <strong lang={w.language}>{w.word}</strong>
                  {w.workTitle && w.workId && (
                    <div className="muted small">
                      <a href={href.work(w.workId)}>{w.workTitle}</a>
                    </div>
                  )}
                </td>
                <td className="pre">{w.definition}</td>
                <td className="context" lang={w.language}>
                  {w.context}
                </td>
                <td>
                  <select aria-label={t('vocab.stateOf', { word: w.word })} value={w.state} onChange={(e) => void setWordState(w, e.target.value as WordState)}>
                    {STATES.map((s) => (
                      <option key={s} value={s}>
                        {t(`vocab.state.${s}` as StringKey)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <button onClick={() => void remove(w)} aria-label={t('vocab.removeWord', { word: w.word })}>
                    {t('prefs.remove')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
