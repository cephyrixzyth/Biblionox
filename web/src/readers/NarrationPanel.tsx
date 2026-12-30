import { narrationSeconds, type NarrationChapter, type NarrationInfo, type WorkDetail } from '@biblionox/api-client'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { ways } from '../lib/waysText'
import { readingFeatures } from './LookupPanel'
import { castOf, spread, type CastChoice } from './narrationCast'
import { NarrationCastEditor } from './NarrationCastEditor'
import { PronunciationEditor } from './PronunciationEditor'
import './narration.css'

const ACTIVE = ['queued', 'running', 'paused']

function stateText(n: NarrationInfo): string {
  if (n.state === 'running') return t(n.stage === 'join' ? 'narration.joining' : 'narration.speaking', { percent: Math.round(n.progress * 100) })
  if (n.state === 'failed') return t('narration.failed', { error: n.error ?? '' })
  return t(`narration.state.${n.state}` as StringKey)
}

/** On the book page of an ebook with an EPUB, when the server has read-aloud voices: make an audiobook. */
export function NarrationPanel({ work, onMade }: { work: WorkDetail; onMade: () => void }) {
  const { client, user } = useApp()
  const [data, setData] = useState<Awaited<ReturnType<typeof client.narrations>> | null>(null)
  const [voices, setVoices] = useState<string[]>([])
  const [voice, setVoice] = useState('')
  const [speed, setSpeed] = useState(1)
  const [error, setError] = useState<string | null>(null)
  // Bumped when a pronunciation changes, so the sample is fetched with it.
  const [edited, setEdited] = useState(0)
  const [book, setBook] = useState<{ chapters: NarrationChapter[]; sample: string } | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  /** The voice of each character; null while the whole book has one voice. An empty choice is the narrator's voice. */
  const [cast, setCast] = useState<CastChoice | null>(null)
  const [looking, setLooking] = useState(false)
  const [hearing, setHearing] = useState(false)
  const sample = useRef<HTMLAudioElement | null>(null)
  const canMake = ['admin', 'user'].includes(user.role)
  const hasEpub = work.editions.some((e) => e.format === 'ebook' && e.holdings.some((h) => h.files?.some((f) => ['epub', 'kepub'].includes(f.format.toLowerCase()))))

  const load = () => client.narrations(work.id).then(setData, () => setData(null))

  useEffect(() => {
    if (!hasEpub) return
    void load()
    void readingFeatures(client).then((f) => {
      setVoices(f?.speech?.voices ?? [])
      setVoice(f?.speech?.voices[0] ?? '')
    })
    if (canMake)
      client.narrationChapters(work.id).then(
        (r) => {
          setBook(r)
          if (!edited) setPicked(new Set(r.chapters.filter((c) => c.selected).map((c) => c.index)))
        },
        // No voices set up, or an older server: the whole book is read, as before.
        () => setBook(null)
      )
  }, [work.id, edited])

  // Leaving the page, or changing the voice or speed, stops the sample.
  useEffect(() => () => sample.current?.pause(), [work.id, voice, speed])

  const busy = data?.narrations.some((n) => ACTIVE.includes(n.state))
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => {
      void client.narrations(work.id).then((d) => {
        setData(d)
        if (d.narrations.some((n) => n.state === 'ready' && !data?.narrations.find((o) => o.id === n.id && o.state === 'ready'))) onMade()
      }, () => undefined)
    }, 3000)
    return () => clearInterval(timer)
  }, [busy])

  if (!hasEpub || !data?.configured) return null

  async function eachTheirOwn(on: boolean) {
    setError(null)
    if (!on) return setCast(null)
    setLooking(true)
    try {
      const { people } = await client.narrationSpeakers(work.id)
      setCast(spread(people, voices, voice))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLooking(false)
    }
  }

  async function start() {
    setError(null)
    try {
      await client.startNarration(work.id, { voice: voice || undefined, speed, ...(book ? { chapters: [...picked].sort((a, b) => a - b) } : {}), ...(cast ? { voices: castOf(cast) } : {}) })
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function hear() {
    if (!book?.sample) return
    setError(null)
    setHearing(true)
    try {
      const url = URL.createObjectURL(await client.speech({ text: book.sample, voice: voice || undefined, speed }))
      sample.current?.pause()
      const audio = new Audio(url)
      sample.current = audio
      audio.onended = () => URL.revokeObjectURL(url)
      await audio.play()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setHearing(false)
    }
  }

  const characters = book?.chapters.reduce((n, c) => n + (picked.has(c.index) ? c.characters : 0), 0) ?? 0
  const minutes = Math.round(narrationSeconds(characters, speed) / 60)
  const pick = (index: number, on: boolean) =>
    setPicked((s) => {
      const next = new Set(s)
      if (on) next.add(index)
      else next.delete(index)
      return next
    })

  return (
    <section className="edition readalong" aria-labelledby="narration-title">
      <h2 id="narration-title">{t('narration.title')}</h2>
      <p className="muted">{t('narration.help')}</p>
      {data.narrations.map((n) => (
        <div key={n.id} className="row" style={{ alignItems: 'center' }}>
          <span>
            {n.voices ? ways('cast.several', { voice: n.voice }) : n.voice} · {stateText(n)}
          </span>
          {ACTIVE.includes(n.state) && <progress max={1} value={n.progress} aria-label={t('narration.title')} />}
          {canMake && (
            <button onClick={() => void client.deleteNarration(n.id).then(load)}>{ACTIVE.includes(n.state) ? t('narration.cancel') : t('narration.forget')}</button>
          )}
        </div>
      ))}
      {canMake && !busy && book && (
        <>
          <details className="narration-chapters">
            <summary>{t('narration.chapters', { picked: picked.size, total: book.chapters.length })}</summary>
            <div className="row">
              <button type="button" onClick={() => setPicked(new Set(book.chapters.map((c) => c.index)))}>
                {t('narration.all')}
              </button>
              <button type="button" onClick={() => setPicked(new Set())}>
                {t('narration.none')}
              </button>
            </div>
            <ul className="plain">
              {book.chapters.map((c) => (
                <li key={c.index}>
                  <label>
                    <input type="checkbox" checked={picked.has(c.index)} onChange={(e) => pick(c.index, e.target.checked)} />
                    {c.title}
                  </label>
                </li>
              ))}
            </ul>
          </details>
          <p className="muted" role="status">
            {minutes >= 60 ? t('narration.estimateHours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 }) : t('narration.estimateMinutes', { minutes: Math.max(picked.size ? 1 : 0, minutes) })}
          </p>
        </>
      )}
      {canMake && !busy && (
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <label>
            {t('readaloud.voice')}{' '}
            <select value={voice} onChange={(e) => setVoice(e.target.value)}>
              {voices.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('readaloud.speed', { speed: speed.toFixed(1) })}{' '}
            <input type="range" min={0.5} max={2} step={0.1} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
          </label>
          {book?.sample && (
            <button type="button" disabled={hearing} onClick={() => void hear()}>
              {hearing ? t('narration.sampling') : t('narration.sample')}
            </button>
          )}
          <button className="primary" disabled={!!book && !picked.size} onClick={() => void start()}>
            {t('narration.start')}
          </button>
        </div>
      )}
      {canMake && !busy && book && voices.length > 1 && (
        <NarrationCastEditor cast={cast} voices={voices} busy={looking} onSwitch={(on) => void eachTheirOwn(on)} onChange={setCast} />
      )}
      {canMake && !busy && (
        <details className="narration-chapters">
          <summary>{t('pronounce.title')}</summary>
          <PronunciationEditor workId={work.id} voice={voice || undefined} serverVoices onChange={() => setEdited((n) => n + 1)} />
        </details>
      )}
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
    </section>
  )
}
