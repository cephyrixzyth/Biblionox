import type { View } from 'foliate-js/view.js'
import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { rt } from '../lib/readingText'
import { Narrator, type NarratorState } from './narrator'

/** Plays, pauses and stops the narration a book brings with it. */
export function NarratorBar({ view, pages, onClose }: { view: View; pages: { doc: Document; index: number }[]; onClose: () => void }) {
  const { readAloud } = useReaderPrefs()
  const [now, setNow] = useState<{ state: NarratorState; words: string | null; error?: string }>({ state: 'stopped', words: null })
  const narrator = useRef<Narrator | null>(null)
  useEffect(() => {
    const n = new Narrator(view, (state, words, error) => setNow({ state, words, error }))
    for (const p of pages) n.know(p.doc, p.index)
    narrator.current = n
    n.setRate(readAloud.rate)
    void n.start()
    return () => n.destroy()
    // One narrator for as long as the bar is up.
  }, [view])
  useEffect(() => narrator.current?.setRate(readAloud.rate), [readAloud.rate])
  const n = () => narrator.current!
  return (
    <div className="readalong-bar readaloud-bar" role="region" aria-label={rt('narrator.title')}>
      <button onClick={() => n().skip(-1)} disabled={now.state === 'stopped'} aria-label={t('readaloud.prev')}>
        ⏮
      </button>
      <button className="primary" onClick={() => (now.state === 'playing' ? n().pause() : now.state === 'paused' ? n().resume() : void n().start())}>
        {now.state === 'playing' ? t('player.pause') : t('player.play')}
      </button>
      <button onClick={() => n().skip(1)} disabled={now.state === 'stopped'} aria-label={t('readaloud.next')}>
        ⏭
      </button>
      <label>
        {t('readaloud.speed', { speed: readAloud.rate.toFixed(1) })}{' '}
        <input type="range" min={0.5} max={2.5} step={0.1} value={readAloud.rate} onChange={(e) => setReaderPrefs({ readAloud: { ...readAloud, rate: Number(e.target.value) } })} />
      </label>
      <span className="readalong-now" aria-live="off">
        {now.error ? t('error.generic', { message: now.error }) : now.words}
      </span>
      <button onClick={onClose}>{t('readaloud.stop')}</button>
    </div>
  )
}
