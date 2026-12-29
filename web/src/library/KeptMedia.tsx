import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { currentLocale } from '../i18n'
import { mt } from '../lib/mediaText'
import { api, upload } from '../tools/api'
import { Notice, useAction, useLoad } from '../tools/ui'
import './media.css'

interface Item {
  id: string
  kind: 'audio' | 'picture'
  title: string | null
  place: string | null
  shared: boolean
  seconds: number | null
  createdAt: string
  mine: boolean
  by: string | null
}
interface New {
  kind: Item['kind']
  blob: Blob
  url: string
}

const clock = (s: number) => {
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60]
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(sec).padStart(2, '0')}`
}

/** Drawn afresh, so the place and phone a photo was taken with don't go along. */
async function redraw(file: File, max = 2000): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return new Promise((done, refuse) => canvas.toBlob((b) => (b ? done(b) : refuse(new Error(mt('badPicture')))), 'image/jpeg', 0.88))
}

/** Records with this device's microphone. */
function useRecorder(done: (sound: Blob) => void) {
  const rec = useRef<MediaRecorder | null>(null)
  const awake = useRef<{ release(): Promise<void> } | null>(null)
  const [state, setState] = useState<'off' | 'on' | 'paused'>('off')
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (state !== 'on') return
    // Counted by the clock: timers slow down in a page that isn't in front.
    const from = Date.now() - seconds * 1000
    const timer = setInterval(() => setSeconds((Date.now() - from) / 1000), 250)
    return () => clearInterval(timer)
    // The time so far is taken up when it starts or goes on.
  }, [state])
  const letGo = () => {
    rec.current?.stream.getTracks().forEach((t) => t.stop())
    rec.current = null
    void awake.current?.release().catch(() => undefined)
    awake.current = null
  }
  useEffect(
    () => () => {
      const r = rec.current
      if (r) r.onstop = null
      if (r?.state !== 'inactive') r?.stop()
      letGo()
    },
    []
  )
  return {
    state,
    seconds,
    async start() {
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch {
        throw new Error(mt('noMicrophone'))
      }
      const r = new MediaRecorder(stream)
      const parts: Blob[] = []
      r.ondataavailable = (e) => e.data.size && parts.push(e.data)
      r.onstop = () => {
        letGo()
        setState('off')
        done(new Blob(parts, { type: r.mimeType }))
      }
      rec.current = r
      setSeconds(0)
      // In pieces, so a long reading doesn't sit in the recorder all at once.
      r.start(5000)
      setState('on')
      // A phone that goes to sleep stops recording.
      awake.current = await (navigator as unknown as { wakeLock?: { request(kind: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null) ?? null
    },
    pause() {
      rec.current?.pause()
      setState('paused')
    },
    resume() {
      rec.current?.resume()
      setState('on')
    },
    stop: () => rec.current?.stop()
  }
}

/** Recordings and pictures kept with a book: one's own, and what others on the server shared. */
export function KeptMedia({ workId, admin }: { workId: string; admin: boolean }) {
  const { client } = useApp()
  const { data, reload } = useLoad(() => api<{ canAdd: boolean; canRecord: boolean; items: Item[] }>(`/works/${workId}/media`), [workId])
  const [fresh, setFresh] = useState<New | null>(null)
  const [title, setTitle] = useState('')
  const [place, setPlace] = useState('')
  const [shared, setShared] = useState(false)
  const action = useAction()
  const take = (kind: Item['kind'], blob: Blob) => setFresh({ kind, blob, url: URL.createObjectURL(blob) })
  const recorder = useRecorder((sound) => take('audio', sound))
  useEffect(() => () => void (fresh && URL.revokeObjectURL(fresh.url)), [fresh])
  if (!data) return null

  const canUseMicrophone = !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'
  const src = (m: Item) => client.fileUrl({ url: `/api/v2/media/${m.id}/file` })
  const name = (m: Item) => m.title ?? mt(m.kind === 'audio' ? 'recording' : 'picture')
  const file = (kind: Item['kind']) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = e.target.files?.[0]
    e.target.value = ''
    if (chosen) void action.run(async () => take(kind, kind === 'picture' ? await redraw(chosen).catch(() => Promise.reject(new Error(mt('badPicture')))) : chosen))
  }
  return (
    <>
      <h2>{mt('title')}</h2>
      <p className="muted">{mt('help')}</p>
      {data.canAdd && !fresh && (
        <div className="media-add">
          {data.canRecord && canUseMicrophone && recorder.state === 'off' && (
            <button type="button" onClick={() => void action.run(recorder.start)}>
              {mt('record')}
            </button>
          )}
          {recorder.state !== 'off' && (
            <>
              <span role="timer" className={recorder.state === 'on' ? 'media-on' : undefined}>
                {mt(recorder.state === 'on' ? 'recordingNow' : 'pausedAt', { time: clock(recorder.seconds) })}
              </span>
              <button type="button" onClick={recorder.state === 'on' ? recorder.pause : recorder.resume}>
                {mt(recorder.state === 'on' ? 'pause' : 'goOn')}
              </button>
              <button type="button" className="primary" onClick={recorder.stop}>
                {mt('stop')}
              </button>
            </>
          )}
          {recorder.state === 'off' && (
            <>
              {data.canRecord && (
                <label className="media-file">
                  {mt('addSound')}
                  <input type="file" accept="audio/*" onChange={file('audio')} />
                </label>
              )}
              <label className="media-file">
                {mt('addPicture')}
                <input type="file" accept="image/*" onChange={file('picture')} />
              </label>
            </>
          )}
        </div>
      )}
      {fresh && (
        <form
          className="media-new"
          onSubmit={(e) => {
            e.preventDefault()
            void action.run(async () => {
              const about = new URLSearchParams({ kind: fresh.kind, title, place, shared: shared ? '1' : '' })
              await upload(`/works/${workId}/media?${about}`, fresh.blob)
              setFresh(null)
              setTitle('')
              setPlace('')
              reload()
              return mt('saved')
            })
          }}
        >
          {fresh.kind === 'audio' ? <audio controls src={fresh.url} aria-label={mt('listen')} /> : <img src={fresh.url} alt={mt('picture')} />}
          <label>
            {mt('name')}
            <input maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            {mt('place')}
            <input maxLength={100} value={place} placeholder={mt('placeHint')} onChange={(e) => setPlace(e.target.value)} />
          </label>
          <label className="media-check">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> {mt('share')}
          </label>
          <div className="media-add">
            <button type="submit" className="primary" disabled={action.busy}>
              {mt(action.busy ? 'saving' : 'save')}
            </button>
            <button type="button" disabled={action.busy} onClick={() => confirm(mt('discardSure')) && setFresh(null)}>
              {mt('discard')}
            </button>
          </div>
        </form>
      )}
      <Notice message={action.message} />
      {data.items.length > 0 && (
        <ul className="plain media-list">
          {data.items.map((m) => (
            <li key={m.id}>
              <strong>{name(m)}</strong>
              <span className="muted small">
                {[m.place, m.mine ? (m.shared ? mt('sharedByYou') : null) : mt('by', { name: m.by ?? '' }), new Date(m.createdAt).toLocaleDateString(currentLocale())].filter(Boolean).join(' · ')}
              </span>
              {m.kind === 'audio' ? (
                <audio controls preload="none" src={src(m)} aria-label={name(m)} />
              ) : (
                <a href={src(m)} target="_blank" rel="noreferrer">
                  <img src={src(m)} alt={name(m)} loading="lazy" />
                </a>
              )}
              {(m.mine || admin) && (
                <div className="media-add">
                  {m.mine && (
                    <label className="media-check">
                      <input
                        type="checkbox"
                        checked={m.shared}
                        disabled={action.busy}
                        onChange={() =>
                          void action.run(async () => {
                            await api(`/media/${m.id}`, 'PATCH', { shared: !m.shared })
                            reload()
                          })
                        }
                      />{' '}
                      {mt('share')}
                    </label>
                  )}
                  <button
                    type="button"
                    disabled={action.busy}
                    aria-label={mt('deleteNamed', { name: name(m) })}
                    onClick={() =>
                      confirm(mt('deleteSure', { name: name(m) })) &&
                      void action.run(async () => {
                        await api(`/media/${m.id}`, 'DELETE')
                        reload()
                      })
                    }
                  >
                    {mt('delete')}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
