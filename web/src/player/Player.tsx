import type { FileInfo, WorkSummary } from '@biblionox/api-client'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { mediaUrl } from '../lib/offline'
import { progressSaver } from '../lib/progress'
import { href } from '../router'
import { buildTimeline, chapterAt, formatTime, locate, type Timeline } from './timeline'

interface Session {
  work: WorkSummary
  holdingId: string
  timeline: Timeline
}

interface PlayerApi {
  session: Session | null
  playing: boolean
  position: number
  start: (work: WorkSummary, holdingId: string, files: FileInfo[], at?: number) => void
  toggle: () => void
  seek: (position: number) => void
  skip: (delta: number) => void
  setRate: (rate: number) => void
  rate: number
  close: () => void
}

const PlayerContext = createContext<PlayerApi | null>(null)

export function usePlayer(): PlayerApi {
  const v = useContext(PlayerContext)
  if (!v) throw new Error('usePlayer outside PlayerProvider')
  return v
}

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]

/** One audio element for the whole app, so playback carries on while you browse. */
export function PlayerProvider({ children }: { children: ReactNode }) {
  const { client } = useApp()
  const audio = useRef<HTMLAudioElement>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [track, setTrack] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [rate, setRateState] = useState(() => Number(localStorage.getItem('biblionox.rate')) || 1)
  const pendingOffset = useRef(0)
  // True from switching tracks until the new one has loaded: until then the element still reports
  // the old track's time, which would put the position in the wrong place.
  const switching = useRef(false)
  const saver = useMemo(() => (session ? progressSaver(client, session.holdingId, 10000) : null), [client, session])

  const loadTrack = useCallback(
    (s: Session, index: number, offset: number, play: boolean) => {
      const el = audio.current
      if (!el) return
      setTrack(index)
      pendingOffset.current = offset
      switching.current = true
      el.src = mediaUrl(client, s.timeline.tracks[index].file)
      el.playbackRate = rate
      if (play) void el.play().catch(() => setPlaying(false))
    },
    [client, rate]
  )

  const start = useCallback(
    (work: WorkSummary, holdingId: string, files: FileInfo[], at = 0) => {
      const s = { work, holdingId, timeline: buildTimeline(files) }
      setSession(s)
      setPosition(at)
      const { index, offset } = locate(s.timeline, at)
      // Wait a tick so the audio element exists on first use.
      queueMicrotask(() => loadTrack(s, index, offset, true))
    },
    [loadTrack]
  )

  const seek = useCallback(
    (pos: number) => {
      if (!session || !audio.current) return
      const p = Math.max(0, session.timeline.duration ? Math.min(pos, session.timeline.duration) : pos)
      const { index, offset } = locate(session.timeline, p)
      if (index === track) audio.current.currentTime = offset
      else loadTrack(session, index, offset, !audio.current.paused)
      setPosition(p)
    },
    [session, track, loadTrack]
  )

  const api: PlayerApi = {
    session,
    playing,
    position,
    rate,
    start,
    seek,
    toggle: () => {
      const el = audio.current
      if (!el) return
      if (el.paused) void el.play()
      else el.pause()
    },
    skip: (d) => seek(position + d),
    setRate: (r) => {
      setRateState(r)
      localStorage.setItem('biblionox.rate', String(r))
      if (audio.current) audio.current.playbackRate = r
    },
    close: () => {
      audio.current?.pause()
      void saver?.flush()
      setSession(null)
    }
  }

  // Lock-screen and headset controls.
  useEffect(() => {
    if (!session || !('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = new MediaMetadata({ title: session.work.title, artist: session.work.contributors.map((c) => c.name).join(', ') })
    navigator.mediaSession.setActionHandler('play', () => void audio.current?.play())
    navigator.mediaSession.setActionHandler('pause', () => audio.current?.pause())
    navigator.mediaSession.setActionHandler('seekbackward', () => api.skip(-30))
    navigator.mediaSession.setActionHandler('seekforward', () => api.skip(30))
  })

  function onTime() {
    if (!session || !audio.current || switching.current) return
    const pos = session.timeline.tracks[track].start + audio.current.currentTime
    setPosition(pos)
    const dur = session.timeline.duration || audio.current.duration || 0
    saver?.update({ fraction: dur ? Math.min(1, pos / dur) : 0, positionSec: pos })
  }

  function onEnded() {
    if (!session) return
    if (track + 1 < session.timeline.tracks.length) loadTrack(session, track + 1, 0, true)
    else {
      saver?.update({ fraction: 1, positionSec: session.timeline.duration, finished: true })
      void saver?.flush()
    }
  }

  return (
    <PlayerContext.Provider value={api}>
      {children}
      <audio
        ref={audio}
        preload="auto"
        onLoadedMetadata={() => {
          if (audio.current && pendingOffset.current) audio.current.currentTime = pendingOffset.current
          pendingOffset.current = 0
          switching.current = false
        }}
        onTimeUpdate={onTime}
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false)
          void saver?.flush()
        }}
        onEnded={onEnded}
      />
    </PlayerContext.Provider>
  )
}

export function MiniPlayer() {
  const p = usePlayer()
  if (!p.session) return null
  const { work, timeline } = p.session
  const ch = chapterAt(timeline, p.position)
  return (
    <section className="miniplayer" aria-label={t('player.title')}>
      <a className="mp-title" href={href.work(work.id)}>
        <strong>{work.title}</strong>
        <span>{timeline.chapters[ch]?.title}</span>
      </a>
      <div className="mp-controls">
        <button onClick={() => p.skip(-30)} aria-label={t('player.back')}>
          ↺30
        </button>
        <button className="mp-play" onClick={p.toggle} aria-label={p.playing ? t('player.pause') : t('player.play')}>
          {p.playing ? '❚❚' : '▶'}
        </button>
        <button onClick={() => p.skip(30)} aria-label={t('player.forward')}>
          30↻
        </button>
      </div>
      <input
        className="mp-seek"
        type="range"
        min={0}
        max={Math.max(1, Math.floor(timeline.duration))}
        value={Math.floor(p.position)}
        onChange={(e) => p.seek(Number(e.target.value))}
        aria-label={t('player.position')}
        aria-valuetext={`${formatTime(p.position)} / ${formatTime(timeline.duration)}`}
      />
      <span className="mp-time">
        {formatTime(p.position)} / {formatTime(timeline.duration)}
      </span>
      <label className="mp-select">
        <span className="sr">{t('player.chapter')}</span>
        <select value={ch} onChange={(e) => p.seek(timeline.chapters[Number(e.target.value)].start)}>
          {timeline.chapters.map((c, i) => (
            <option key={i} value={i}>
              {c.title}
            </option>
          ))}
        </select>
      </label>
      <label className="mp-select">
        <span className="sr">{t('player.speed')}</span>
        <select value={p.rate} onChange={(e) => p.setRate(Number(e.target.value))}>
          {RATES.map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
      </label>
      <button onClick={p.close} aria-label={t('player.close')}>
        ✕
      </button>
    </section>
  )
}
