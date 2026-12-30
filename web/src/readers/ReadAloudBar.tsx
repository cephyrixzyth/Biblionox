import { applyPronunciations, speakable, type PronunciationRule } from '@biblionox/api-client'
import type { View } from 'foliate-js/view.js'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { readingFeatures } from './LookupPanel'
import { PronunciationEditor } from './PronunciationEditor'
import { deviceSpeaker, deviceVoices, ReadAloud, serverSpeaker, type ReadAloudState, type Voice } from './readaloud'

export function useReadAloud(viewRef: RefObject<View | null>, title: string, workId: string) {
  const { client } = useApp()
  const prefs = useReaderPrefs().readAloud
  const [state, setState] = useState<ReadAloudState>('stopped')
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<ReadAloud | null>(null)
  const rules = useRef<PronunciationRule[]>([])
  const reload = useCallback(() => {
    client.pronunciations(workId).then(
      (r) => (rules.current = r.apply),
      // An older server, or offline: words are said as written.
      () => undefined
    )
  }, [client, workId])
  useEffect(reload, [reload])

  const speaker = useMemo(
    () => (prefs.engine === 'server' ? serverSpeaker((s) => client.speech({ text: s, voice: prefs.voice ?? undefined }), prefs.rate) : deviceSpeaker({ voice: prefs.voice, rate: prefs.rate })),
    [client, prefs.engine, prefs.voice, prefs.rate]
  )

  function controller() {
    if (!ref.current && viewRef.current) {
      ref.current = new ReadAloud(
        viewRef.current,
        speaker,
        (s, line, err) => {
          setState(s)
          setText(line)
          setError(err ?? null)
        },
        (line, lang) => speakable(applyPronunciations(line, rules.current), lang)
      )
    }
    return ref.current
  }

  useEffect(() => ref.current?.setSpeaker(speaker), [speaker])
  useEffect(() => () => ref.current?.stop(), [])

  // Headphone and lock-screen buttons.
  useEffect(() => {
    const ms = navigator.mediaSession
    if (!ms || state === 'stopped') return
    ms.metadata = new MediaMetadata({ title })
    ms.setActionHandler('play', () => ref.current?.resume())
    ms.setActionHandler('pause', () => ref.current?.pause())
    ms.setActionHandler('nexttrack', () => ref.current?.skip(1))
    ms.setActionHandler('previoustrack', () => ref.current?.skip(-1))
    return () => {
      for (const a of ['play', 'pause', 'nexttrack', 'previoustrack'] as const) ms.setActionHandler(a, null)
    }
  }, [state === 'stopped', title])

  return {
    state,
    text,
    error,
    start: (from?: Range | null) => void controller()?.start(from),
    toggle: () => controller()?.toggle(),
    skip: (by: 1 | -1) => ref.current?.skip(by),
    stop: () => ref.current?.stop(),
    workId,
    reload
  }
}

export function ReadAloudBar({ ra, onClose }: { ra: ReturnType<typeof useReadAloud>; onClose: () => void }) {
  const { client } = useApp()
  const prefs = useReaderPrefs().readAloud
  const [device, setDevice] = useState<Voice[]>(deviceVoices)
  const [server, setServer] = useState<string[] | null>(null)
  const [words, setWords] = useState(false)

  useEffect(() => {
    const synth = window.speechSynthesis
    const update = () => setDevice(deviceVoices())
    synth?.addEventListener?.('voiceschanged', update)
    void readingFeatures(client).then((f) => setServer(f?.speech?.voices ?? null))
    return () => synth?.removeEventListener?.('voiceschanged', update)
  }, [client])

  const voices = prefs.engine === 'server' ? (server ?? []).map((v) => ({ id: v, label: v })) : device
  const set = (patch: Partial<typeof prefs>) => setReaderPrefs({ readAloud: { ...prefs, ...patch } })

  return (
    <div className="readalong-bar readaloud-bar" role="region" aria-label={t('readaloud.region')}>
      <button onClick={() => ra.skip(-1)} disabled={ra.state === 'stopped'} aria-label={t('readaloud.prev')}>
        ⏮
      </button>
      <button className="primary" onClick={ra.toggle}>
        {ra.state === 'playing' ? t('player.pause') : t('player.play')}
      </button>
      <button onClick={() => ra.skip(1)} disabled={ra.state === 'stopped'} aria-label={t('readaloud.next')}>
        ⏭
      </button>
      {server && (
        <label>
          {t('readaloud.engine')}{' '}
          <select value={prefs.engine} onChange={(e) => set({ engine: e.target.value as 'device' | 'server', voice: null })}>
            <option value="device">{t('readaloud.device')}</option>
            <option value="server">{t('readaloud.server')}</option>
          </select>
        </label>
      )}
      <label>
        {t('readaloud.voice')}{' '}
        <select value={prefs.voice ?? ''} onChange={(e) => set({ voice: e.target.value || null })}>
          <option value="">{t('readaloud.defaultVoice')}</option>
          {voices.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('readaloud.speed', { speed: prefs.rate.toFixed(1) })}{' '}
        <input type="range" min={0.5} max={2.5} step={0.1} value={prefs.rate} onChange={(e) => set({ rate: Number(e.target.value) })} />
      </label>
      <button type="button" aria-expanded={words} onClick={() => setWords(!words)}>
        {t('pronounce.title')}
      </button>
      {words && <PronunciationEditor workId={ra.workId} voice={prefs.engine === 'server' ? (prefs.voice ?? undefined) : undefined} serverVoices={prefs.engine === 'server'} onChange={ra.reload} />}
      <span className="readalong-now" aria-live="off">
        {ra.error ? (/^[a-z]+(-[a-z]+)*$/.test(ra.error) ? t('readaloud.failed') : t('error.generic', { message: ra.error })) : (ra.text ?? t('readaloud.hint'))}
      </span>
      <button
        onClick={() => {
          ra.stop()
          onClose()
        }}
      >
        {t('readaloud.stop')}
      </button>
    </div>
  )
}
