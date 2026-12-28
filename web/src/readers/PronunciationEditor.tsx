import type { Pronunciations } from '@biblionox/api-client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import './pronounce.css'

/**
 * "Say this as that", for synthetic voices: for one book, its series or every book, with a button
 * to hear it. The server's voice is used when that is what reads; otherwise the device's.
 */
export function PronunciationEditor({ workId, voice, serverVoices, onChange }: { workId: string; voice?: string; serverVoices: boolean; onChange?: () => void }) {
  const { client, user } = useApp()
  const [data, setData] = useState<Pronunciations | null>(null)
  const [term, setTerm] = useState('')
  const [say, setSay] = useState('')
  const [where, setWhere] = useState('book')
  const [error, setError] = useState<string | null>(null)
  const playing = useRef<HTMLAudioElement | null>(null)
  const canEdit = user.role !== 'guest'

  const load = useCallback(
    () =>
      client.pronunciations(workId).then(setData, (e) => {
        setError((e as Error).message)
      }),
    [client, workId]
  )
  useEffect(() => void load(), [load])
  useEffect(() => () => playing.current?.pause(), [])

  async function hear(words: string) {
    setError(null)
    try {
      if (!serverVoices) {
        window.speechSynthesis?.cancel()
        window.speechSynthesis?.speak(new SpeechSynthesisUtterance(words))
        return
      }
      const url = URL.createObjectURL(await client.speech({ text: words, voice }))
      playing.current?.pause()
      const audio = new Audio(url)
      playing.current = audio
      audio.onended = () => URL.revokeObjectURL(url)
      await audio.play()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function change(work: () => Promise<void>) {
    setError(null)
    try {
      await work()
      await load()
      onChange?.()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const scope = () => (where === 'book' ? { workId } : where === 'all' ? {} : { seriesId: where })

  return (
    <div className="pronounce">
      <p className="muted">{t('pronounce.help')}</p>
      {canEdit && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void change(async () => {
              await client.savePronunciation({ term, say, ...scope() })
              setTerm('')
              setSay('')
            })
          }}
        >
          <label>
            {t('pronounce.term')}
            <input value={term} onChange={(e) => setTerm(e.target.value)} maxLength={100} required />
          </label>
          <label>
            {t('pronounce.say')}
            <input value={say} onChange={(e) => setSay(e.target.value)} maxLength={200} required />
          </label>
          <label>
            {t('pronounce.where')}
            <select value={where} onChange={(e) => setWhere(e.target.value)}>
              <option value="book">{t('pronounce.thisBook')}</option>
              {data?.series.map((s) => (
                <option key={s.id} value={s.id}>
                  {t('pronounce.series', { name: s.name })}
                </option>
              ))}
              <option value="all">{t('pronounce.everywhere')}</option>
            </select>
          </label>
          <button type="button" disabled={!say.trim()} onClick={() => void hear(say)}>
            {t('pronounce.hear')}
          </button>
          <button type="submit">{t('pronounce.add')}</button>
        </form>
      )}
      {data && !data.entries.length && <p className="muted">{t('pronounce.none')}</p>}
      <ul className="plain">
        {data?.entries.map((p) => (
          <li key={p.id}>
            <span>
              <strong>{p.term}</strong> → {p.say} <span className="muted">{p.about ?? t('pronounce.everywhere')}</span>
            </span>
            <button type="button" aria-label={t('pronounce.hearTerm', { term: p.term })} onClick={() => void hear(p.say)}>
              {t('pronounce.hear')}
            </button>
            {canEdit && (
              <button type="button" aria-label={t('pronounce.remove', { term: p.term })} onClick={() => void change(() => client.deletePronunciation(p.id))}>
                {t('pronounce.delete')}
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p className="error" role="alert">
          {t('error.generic', { message: error })}
        </p>
      )}
    </div>
  )
}
