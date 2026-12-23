import type { NarrationInfo, WorkDetail } from '@biblionox/api-client'
import { useEffect, useState } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { readingFeatures } from './LookupPanel'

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
  }, [work.id])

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

  async function start() {
    setError(null)
    try {
      await client.startNarration(work.id, { voice: voice || undefined, speed })
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <section className="edition readalong" aria-labelledby="narration-title">
      <h2 id="narration-title">{t('narration.title')}</h2>
      <p className="muted">{t('narration.help')}</p>
      {data.narrations.map((n) => (
        <div key={n.id} className="row" style={{ alignItems: 'center' }}>
          <span>
            {n.voice} · {stateText(n)}
          </span>
          {ACTIVE.includes(n.state) && <progress max={1} value={n.progress} aria-label={t('narration.title')} />}
          {canMake && (
            <button onClick={() => void client.deleteNarration(n.id).then(load)}>{ACTIVE.includes(n.state) ? t('narration.cancel') : t('narration.forget')}</button>
          )}
        </div>
      ))}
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
          <button className="primary" onClick={() => void start()}>
            {t('narration.start')}
          </button>
        </div>
      )}
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
    </section>
  )
}
