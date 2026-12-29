import {
  DEFAULT_LISTENING,
  audioLocator,
  cueAt,
  episodeMarks,
  episodeSkip,
  locatorEnd,
  locatorSeconds,
  pauseSkip,
  sleepDue,
  sleepFade,
  sleepRemaining,
  smartRewindSeconds,
  type Annotation,
  type EpisodeChapter,
  type EpisodeSkips,
  type FileInfo,
  type PodcastEpisode,
  type ListeningSettings,
  type NextInSeries,
  type Pause,
  type QueueItem,
  type SleepTimer,
  type TranscriptCue,
  type WorkDetail,
  type WorkSummary
} from '@biblionox/api-client'
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { mediaUrl } from '../lib/offline'
import { ClipActions, ClipButtons } from './Clips'
import { p as panelText } from '../panels/text'
import { episodeSaver } from '../podcasts/progress'
import { progressSaver } from '../lib/progress'
import { GuidePanel } from '../readers/GuidePanel'
import { readingFeatures } from '../readers/LookupPanel'
import { href } from '../router'
import { ev } from '../lib/eveningText'
import { ls } from '../lib/listeningText'
import { readerPrefs, setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { bedtimeMinutes } from './bedtime'
import { noteJump, type Jump } from './jumps'
import './big-player.css'
import '../readers/evening.css'
import { NextBookCard } from './NextBookCard'
import { useCast, type Cast } from './cast'
import { LiveLink } from './LiveLink'
import { buildTimeline, chapterAt, formatTime, locate, type Timeline } from './timeline'

interface Session {
  /** The book playing; null for a podcast episode. */
  work: WorkSummary | null
  /** The podcast episode playing, when it is one. */
  episode: PodcastEpisode | null
  holdingId: string | null
  title: string
  subtitle: string
  link: string
  timeline: Timeline
}

type SettingsPatch = Partial<Record<keyof ListeningSettings, number | boolean | null>>

interface PlayerApi {
  session: Session | null
  playing: boolean
  /** The audio could not be loaded or played. */
  playError: boolean
  /** Volume boost can't be used on what is playing (an episode streamed from the show's own site). */
  boostUnavailable: boolean
  /** Playing on a speaker or a TV. Null while the sound goes through boost, which can't be sent. */
  cast: Cast | null
  position: number
  /** Length of what's playing, from the catalogue or else from the audio itself. */
  duration: number
  startEpisode: (episode: PodcastEpisode, at?: number) => void
  start: (work: WorkSummary, holdingId: string, files: FileInfo[], at?: number) => void
  /** Loads a book by id and plays its audiobook from where it was left. */
  playWork: (workId: string, holdingId?: string | null, at?: number) => Promise<void>
  toggle: () => void
  seek: (position: number) => void
  /** Plays a stretch of the book and stops at its end. */
  playPart: (from: number, to: number) => void
  skip: (delta: number) => void
  /** Sets the speed and keeps it for this book. */
  setRate: (rate: number) => void
  rate: number
  close: () => void
  settings: ListeningSettings
  /** Saves settings for this book (speed, boost, skip silence) or as your defaults. */
  saveSettings: (patch: SettingsPatch, scope: 'book' | 'default') => Promise<void>
  sleep: SleepTimer
  setSleep: (choice: 'off' | 'chapter' | number) => void
  /** Someone is using the player: a sleep timer's fading sound comes back to normal at once. */
  wake: () => void
  queue: QueueItem[]
  refreshQueue: () => Promise<void>
  /** Starts the next book in Up Next now. */
  playNext: () => Promise<void>
  /** Whether skip silence has its pause map: null while unknown, false while the server finds pauses. */
  pausesReady: boolean | null
  /** The next book of a series, offered when an audiobook ends. */
  offer: NextInSeries | null
  dismissOffer: () => void
  /** Where the last long jump left from, and the way back there. */
  jumpedFrom: number | null
  undoJump: () => void
  /** Counts what the person did, as against what followed from it or came from elsewhere. */
  acts: number
  /** A file is on its way, so the place isn't known yet. */
  loading: boolean
  /** Falls in with others: no way back is offered and nothing is saved as a setting. */
  go: (to: { playing: boolean; position?: number; rate: number }) => void
  /** The room this player keeps in step with. */
  room: string | null
  setRoom: (code: string | null, ended?: boolean) => void
  /** The room was left because it is over. */
  roomEnded: boolean
  people: string[]
  setPeople: (names: string[], by: string) => void
}

const PlayerContext = createContext<PlayerApi | null>(null)

export function usePlayer(): PlayerApi {
  const v = useContext(PlayerContext)
  if (!v) throw new Error('usePlayer outside PlayerProvider')
  return v
}

const RATES = [0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const BOOSTS = [1, 1.5, 2, 3]
const SLEEP_MINUTES = [5, 10, 15, 30, 45, 60]
const RATE_KEY = 'biblionox.rate'

/** The audiobook copy to play from a work's details, and where it was left. */
function playable(work: WorkDetail, holdingId?: string | null) {
  const holdings = work.editions.filter((e) => e.format === 'audiobook').flatMap((e) => e.holdings.filter((h) => (h.files ?? []).some((f) => f.mime.startsWith('audio/'))))
  const h = holdings.find((x) => x.id === holdingId) ?? holdings[0]
  if (!h) return null
  const p = work.progress?.[h.id]
  return { holding: h, files: (h.files ?? []).filter((f) => f.mime.startsWith('audio/')), at: p && !p.finished ? (p.positionSec ?? 0) : 0 }
}

/** One audio element for the whole app, so playback carries on while you browse. */
export function PlayerProvider({ children }: { children: ReactNode }) {
  const { client } = useApp()
  // Two audio elements. Volume boost wires one into the Web Audio API for good, and audio routed
  // that way is silent when it comes from another site without that site's say-so, as a streamed
  // podcast episode does. So streamed episodes play on the second, untouched element.
  const local = useRef<HTMLAudioElement>(null)
  const direct = useRef<HTMLAudioElement>(null)
  /** The element in use now. */
  const audio = useRef<HTMLAudioElement | null>(null)
  const [playError, setPlayError] = useState(false)
  const [base, setSession] = useState<Session | null>(null)
  const [chapters, setChapters] = useState<{ id: string; list: EpisodeChapter[] } | null>(null)
  const [track, setTrack] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [mediaDuration, setMediaDuration] = useState(0)
  const [settings, setSettings] = useState<ListeningSettings>(() => ({ ...DEFAULT_LISTENING, speed: Number(localStorage.getItem(RATE_KEY)) || 1 }))
  const [sleep, setSleepState] = useState<SleepTimer>(null)
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [pauses, setPauses] = useState<Pause[] | null>(null)
  const [pausesReady, setPausesReady] = useState<boolean | null>(null)
  const [offer, setOffer] = useState<NextInSeries | null>(null)
  const [jumps, setJumps] = useState<Jump[]>([])
  /** Until when the bedtime timer stays off, because someone switched it off by hand. */
  const bedOff = useRef(0)
  /** Counts what has been started or closed, so a late answer about an earlier book is dropped. */
  const turn = useRef(0)
  /** Where what is playing was started from. */
  const startedAt = useRef(0)
  const cast = useCast(audio, playing)
  const [acts, setActs] = useState(0)
  const act = () => setActs((n) => n + 1)
  const [room, setRoomCode] = useState<string | null>(null)
  const [roomEnded, setRoomEnded] = useState(false)
  const [people, setPeople] = useState<string[]>([])
  const rate = settings.speed
  const pendingOffset = useRef(0)
  const pausedAt = useRef<number | null>(null)
  const graph = useRef<{ ctx: AudioContext; gain: GainNode; source: AudioNode; even: DynamicsCompressorNode } | null>(null)
  // True from switching tracks until the new one has loaded: until then the element still reports
  // the old track's time, which would put the position in the wrong place.
  const switching = useRef(false)
  const saver = useMemo(() => {
    if (base?.episode) return episodeSaver(client, base.episode.id, 10000)
    return base?.holdingId ? progressSaver(client, base.holdingId, 10000) : null
  }, [client, base])
  // An episode's chapters arrive after it starts, and its length from the audio itself.
  const session = useMemo<Session | null>(() => {
    if (!base?.episode || chapters?.id !== base.episode.id) return base
    return { ...base, timeline: { ...base.timeline, chapters: episodeMarks(chapters.list, mediaDuration || base.timeline.duration) } }
  }, [base, chapters, mediaDuration])
  // The parts of this show's episodes the person skips. The opening is only passed when the episode
  // starts from its beginning, and the ending once, so going back to hear either still works.
  const showId = base?.episode?.podcastId
  const skips = useRef<{ parts: EpisodeSkips; start: boolean; end: boolean } | null>(null)
  const episodeId = base?.episode?.id
  useEffect(() => {
    skips.current = null
    if (!showId || !episodeId) return
    let live = true
    client.podcastSkips(showId).then(
      (parts) => live && (skips.current = { parts, start: startedAt.current < 1, end: true }),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, showId, episodeId])
  useEffect(() => {
    if (!episodeId) return
    let live = true
    client.podcastChapters(episodeId).then(
      (r) => live && setChapters({ id: episodeId, list: r.chapters }),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, episodeId])

  const loadTrack = useCallback(
    (s: Session, index: number, offset: number, play: boolean) => {
      const el = s.episode && !s.episode.downloaded ? direct.current : local.current
      if (!el) return
      const old = audio.current
      audio.current = el
      if (old && old !== el) {
        old.pause()
        old.removeAttribute('src')
        old.load()
      }
      setTrack(index)
      setPlayError(false)
      pendingOffset.current = offset
      switching.current = true
      el.src = mediaUrl(client, s.timeline.tracks[index].file)
      el.playbackRate = rate
      if (play) void el.play().catch(() => setPlaying(false))
    },
    [client, rate]
  )

  /** Where a clip being played ends; going anywhere else forgets it. */
  const partEnd = useRef<number | null>(null)
  const begin = useCallback(
    (s: Session, at: number) => {
      partEnd.current = null
      turn.current++
      startedAt.current = at
      setOffer(null)
      setJumps([])
      setSession(s)
      setPosition(at)
      setMediaDuration(0)
      pausedAt.current = null
      const { index, offset } = locate(s.timeline, at)
      // Wait a tick so the audio element exists on first use.
      queueMicrotask(() => loadTrack(s, index, offset, true))
    },
    [loadTrack]
  )

  const start = useCallback(
    (work: WorkSummary, holdingId: string, files: FileInfo[], at = 0) => {
      begin({ work, episode: null, holdingId, title: work.title, subtitle: work.contributors.map((c) => c.name).join(', '), link: href.work(work.id), timeline: buildTimeline(files) }, at)
    },
    [begin]
  )

  const startEpisode = useCallback(
    (episode: PodcastEpisode, at = 0) => {
      // One track: the downloaded file, or the feed's own file when not downloaded.
      const file: FileInfo = { id: episode.id, name: episode.title, format: 'audio', mime: '', size: episode.size, trackIndex: 0, durationSec: episode.durationSec, chapters: null, url: episode.audioUrl }
      const tl = buildTimeline([file])
      tl.chapters = []
      begin({ work: null, episode, holdingId: null, title: episode.title, subtitle: episode.podcastTitle ?? '', link: href.podcast(episode.podcastId), timeline: tl }, at)
    },
    [begin]
  )

  const duration = session ? session.timeline.duration || mediaDuration : 0

  const playWork = useCallback(
    async (workId: string, holdingId?: string | null, at?: number) => {
      const work = await client.work(workId)
      const pick = playable(work, holdingId)
      if (pick) start(work, pick.holding.id, pick.files, at ?? pick.at)
    },
    [client, start]
  )

  const refreshQueue = useCallback(async () => {
    try {
      setQueue((await client.queue()).items)
    } catch {
      // An older server has no Up Next.
      setQueue([])
    }
  }, [client])

  useEffect(() => {
    void refreshQueue()
  }, [refreshQueue])

  // The book's settings (speed and the rest), when a book starts.
  const workId = session?.work?.id
  const changes = useRef(0)
  useEffect(() => {
    if (!workId) return
    let live = true
    const asked = changes.current
    client.listeningSettings(workId).then(
      // Something changed while this was on its way: the answer to that is newer.
      (r) => live && changes.current === asked && setSettings(r.effective),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, workId])

  useEffect(() => {
    if (audio.current) audio.current.playbackRate = rate
  }, [rate])

  const evenLoudness = !!settings.evenLoudness
  // Volume boost goes through the Web Audio API, which can go past the element's maximum of 1, and
  // evens out loud and quiet. Sound sent to a speaker or TV doesn't come through here.
  useEffect(() => {
    const el = local.current
    if (!el || (settings.volumeBoost <= 1 && !evenLoudness && !graph.current) || cast.connected) return
    if (!graph.current) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctx) return
      const ctx = new Ctx()
      const gain = ctx.createGain()
      gain.connect(ctx.destination)
      // Whatever is louder than a quiet voice is held back six to one, and the whole is raised to make up for it.
      const even = new DynamicsCompressorNode(ctx, { threshold: -32, knee: 18, ratio: 6, attack: 0.005, release: 0.3 })
      even.connect(gain)
      graph.current = { ctx, gain, even, source: ctx.createMediaElementSource(el) }
    }
    graph.current.source.disconnect()
    graph.current.source.connect(evenLoudness ? graph.current.even : graph.current.gain)
    graph.current.gain.gain.value = settings.volumeBoost
    void graph.current.ctx.resume().catch(() => undefined)
  }, [settings.volumeBoost, evenLoudness, session, cast.connected])

  // A sleep timer eases the sound down over its last seconds. Where the volume can't be set (some
  // phones' browsers) it plays on as it is and stops all the same.
  const fading = useRef(false)
  /** The timer someone touched the player during: it still stops, without fading again. */
  const held = useRef<SleepTimer>(null)
  const boost = settings.volumeBoost
  const setLoudness = useCallback(
    (share: number) => {
      fading.current = share < 1
      const el = audio.current
      if (!el) return
      // Audio wired into Web Audio for boost is turned down there, which also works where the element's volume can't be set.
      if (el === local.current && graph.current) graph.current.gain.gain.value = boost * share
      else el.volume = share
    },
    [boost]
  )
  const wake = useCallback(() => {
    if (!fading.current) return
    held.current = sleep
    setLoudness(1)
  }, [sleep, setLoudness])
  useEffect(() => {
    if (!sleep || !session) return
    const id = setInterval(() => {
      const el = audio.current
      if (!el || el.paused || switching.current || held.current === sleep) return
      setLoudness(sleepFade(sleep, session.timeline, session.timeline.tracks[track].start + el.currentTime, rate))
    }, 250)
    // Stopped, switched off or given more time: the normal volume comes back.
    return () => {
      clearInterval(id)
      setLoudness(1)
    }
  }, [sleep, session, track, rate, setLoudness])

  // Skip silence uses the server's map of the book's pauses; it asks for one if there isn't one yet.
  const holdingId = session?.holdingId ?? undefined
  useEffect(() => {
    setPauses(null)
    setPausesReady(null)
    if (!holdingId || !settings.skipSilence) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async (asked: boolean) => {
      try {
        const r = await client.pauses(holdingId)
        if (!live) return
        if (r.ready) {
          setPauses(r.silences)
          setPausesReady(true)
          return
        }
        setPausesReady(false)
        if (!asked) await client.findPauses(holdingId)
        timer = setTimeout(() => void load(true), 15_000)
      } catch {
        if (live) setPausesReady(null)
      }
    }
    void load(false)
    return () => {
      live = false
      if (timer) clearTimeout(timer)
    }
  }, [client, holdingId, settings.skipSilence])

  const seek = useCallback(
    (pos: number) => {
      if (!session || !audio.current) return
      const p = Math.max(0, duration ? Math.min(pos, duration) : pos)
      const { index, offset } = locate(session.timeline, p)
      if (index === track) {
        // Safari forgets a position set before it knows the file, so it is set again then.
        if (audio.current.readyState === 0) pendingOffset.current = offset
        audio.current.currentTime = offset
      } else loadTrack(session, index, offset, !audio.current.paused)
      setPosition(p)
    },
    [session, track, loadTrack, duration]
  )

  const setSleep = useCallback(
    (choice: 'off' | 'chapter' | number) => {
      if (choice === 'off') {
        bedOff.current = Date.now() + 12 * 3_600_000
        return setSleepState(null)
      }
      if (choice === 'chapter') return setSleepState(session ? { kind: 'chapter', chapter: chapterAt(session.timeline, position) } : null)
      setSleepState({ kind: 'minutes', minutes: choice, until: Date.now() + choice * 60_000 })
    },
    [session, position]
  )

  // A timer in minutes runs out even while nothing else happens.
  useEffect(() => {
    if (sleep?.kind !== 'minutes') return
    const id = setInterval(() => {
      if (sleepDue(sleep, { chapters: [] }, 0)) {
        audio.current?.pause()
        setSleepState(null)
      }
    }, 1000)
    return () => clearInterval(id)
  }, [sleep])

  const saveSettings = useCallback(
    async (patch: SettingsPatch, scope: 'book' | 'default') => {
      // Show the change at once; the server's answer settles it.
      changes.current++
      setSettings((s) => ({ ...s, ...(Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null)) as Partial<ListeningSettings>) }))
      if (typeof patch.speed === 'number') localStorage.setItem(RATE_KEY, String(patch.speed))
      try {
        const r = await client.saveListeningSettings(patch, scope === 'book' ? workId : undefined)
        if (scope === 'book' || !workId) setSettings(r.effective)
        else setSettings((await client.listeningSettings(workId)).effective)
      } catch {
        // Kept for this session only.
      }
    },
    [client, workId]
  )

  const playNext = useCallback(async () => {
    try {
      const { next } = await client.advanceQueue()
      await refreshQueue()
      if (next) await playWork(next.workId, next.holdingId)
    } catch {
      // Nothing to play next.
    }
  }, [client, playWork, refreshQueue])

  const api: PlayerApi = {
    session,
    playing,
    playError,
    boostUnavailable: (!!session?.episode && !session.episode.downloaded) || cast.connected,
    cast: audio.current === local.current && graph.current ? null : cast,
    position,
    duration,
    rate,
    start,
    startEpisode,
    playWork,
    seek: (to) => {
      act()
      setJumps((list) => noteJump(list, position, to, Date.now()))
      partEnd.current = null
      seek(to)
    },
    playPart: (from, to) => {
      act()
      setJumps((list) => noteJump(list, position, from, Date.now()))
      seek(from)
      partEnd.current = to
      pausedAt.current = null
      if (audio.current?.paused) void audio.current.play().catch(() => setPlaying(false))
    },
    toggle: () => {
      const el = audio.current
      if (!el) return
      act()
      if (!el.paused) return el.pause()
      // Back a little after a pause, so you pick up the thread.
      if (settings.smartRewind && pausedAt.current) {
        const back = smartRewindSeconds(Date.now() - pausedAt.current)
        if (back) seek(position - back)
      }
      pausedAt.current = null
      setOffer(null)
      void el.play().catch(() => setPlaying(false))
    },
    skip: (d) => {
      act()
      partEnd.current = null
      seek(position + d)
    },
    setRate: (r) => {
      act()
      void saveSettings({ speed: r }, 'book')
    },
    close: () => {
      audio.current?.pause()
      void saver?.flush()
      setSleepState(null)
      turn.current++
      setOffer(null)
      setSession(null)
      setRoomCode(null)
    },
    settings,
    saveSettings,
    sleep,
    setSleep,
    wake,
    queue,
    refreshQueue,
    playNext,
    pausesReady,
    offer,
    dismissOffer: () => setOffer(null),
    jumpedFrom: jumps.at(-1)?.from ?? null,
    undoJump: () => {
      const last = jumps.at(-1)
      if (!last) return
      act()
      setJumps(jumps.slice(0, -1))
      seek(last.from)
    },
    acts,
    get loading() {
      return switching.current
    },
    go: (to) => {
      const el = audio.current
      if (!el) return
      if (to.rate !== rate) setSettings((s) => ({ ...s, speed: to.rate }))
      if (to.position !== undefined) seek(to.position)
      if (to.playing && el.paused) void el.play().catch(() => setPlaying(false))
      else if (!to.playing && !el.paused) el.pause()
    },
    room,
    setRoom: (code, ended = false) => {
      setRoomEnded(ended)
      setPeople([])
      setRoomCode(code)
    },
    roomEnded,
    people,
    setPeople
  }

  // Lock-screen and headset controls. The handlers are set once per book and reach the newest
  // state through a ref; before, all of this was redone on every render, several times a second.
  const controls = useRef({ api, back: settings.skipBack, forward: settings.skipForward, playNext })
  controls.current = { api, back: settings.skipBack, forward: settings.skipForward, playNext }
  const mediaTitle = session?.title
  const mediaArtist = session?.subtitle
  const mediaArt = session?.episode?.imageUrl ?? session?.episode?.podcastImageUrl
  useEffect(() => {
    if (mediaTitle === undefined || !('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = new MediaMetadata({ title: mediaTitle, artist: mediaArtist, ...(mediaArt ? { artwork: [{ src: mediaArt }] } : {}) })
    navigator.mediaSession.setActionHandler('play', () => (controls.current.api.wake(), controls.current.api.toggle()))
    navigator.mediaSession.setActionHandler('pause', () => (controls.current.api.wake(), audio.current?.paused || controls.current.api.toggle()))
    navigator.mediaSession.setActionHandler('seekbackward', () => (controls.current.api.wake(), controls.current.api.skip(-controls.current.back)))
    navigator.mediaSession.setActionHandler('seekforward', () => (controls.current.api.wake(), controls.current.api.skip(controls.current.forward)))
  }, [mediaTitle, mediaArtist, mediaArt])
  const hasNext = queue.length > 0
  useEffect(() => {
    if (mediaTitle === undefined || !('mediaSession' in navigator)) return
    navigator.mediaSession.setActionHandler('nexttrack', hasNext ? () => void controls.current.playNext() : null)
  }, [mediaTitle, hasNext])

  // Closing the tab or switching away on a phone: save the place now, not at the next ten-second mark.
  useEffect(() => {
    if (!saver) return
    const save = () => void saver.flush()
    const hidden = () => {
      if (document.visibilityState === 'hidden') save()
    }
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [saver])

  function onTime() {
    if (!session || !audio.current || switching.current) return
    const pos = session.timeline.tracks[track].start + audio.current.currentTime
    setPosition(pos)
    if (partEnd.current !== null && pos >= partEnd.current) {
      partEnd.current = null
      audio.current.pause()
    }
    const dur = session.timeline.duration || audio.current.duration || 0
    const skip = session.episode && skips.current
    // An episode stopped at its ending has been heard; a place inside the ending keeps it so.
    const heard = !!skip && !skip.end && dur > 0 && pos >= dur - skip.parts.end
    if (session.episode) saver?.update({ fraction: dur ? Math.min(1, pos / dur) : 0, positionSec: pos, durationSec: Number.isFinite(dur) ? dur : undefined, finished: heard || undefined })
    else saver?.update({ fraction: dur ? Math.min(1, pos / dur) : 0, positionSec: pos })
    if (sleep?.kind === 'chapter' && sleepDue(sleep, session.timeline, pos)) {
      audio.current.pause()
      setSleepState(null)
      return
    }
    if (skip && !audio.current.paused) {
      const step = episodeSkip({ start: skip.start ? skip.parts.start : 0, end: skip.end ? skip.parts.end : 0 }, pos, dur)
      skip.start = false
      if (step && 'to' in step) seek(step.to)
      else if (step) {
        skip.end = false
        audio.current.pause()
        void onEnded()
        return
      }
    }
    // Everyone in a room hears the same moment, pauses and all.
    if (settings.skipSilence && !room && pauses && !audio.current.paused) {
      const to = pauseSkip(pauses, pos)
      if (to !== null) seek(to)
    }
  }

  async function onEnded() {
    if (!session) return
    if (track + 1 < session.timeline.tracks.length) return loadTrack(session, track + 1, 0, true)
    saver?.update({ fraction: 1, positionSec: duration, finished: true })
    await saver?.flush()
    // Up next holds books; an episode ending stops here.
    if (!session.work) return
    const ended = turn.current
    const done = session.work.id
    try {
      if (settings.autoAdvance) {
        const { next } = await client.advanceQueue(done)
        await refreshQueue()
        if (next) return await playWork(next.workId, next.holdingId)
      } else if ((await client.queue()).items.some((i) => i.workId !== done)) {
        // Up Next comes first, even when it doesn't start by itself.
        return
      }
    } catch {
      // Up Next isn't available; the series may still have something.
    }
    try {
      const { next } = await client.nextInSeries(done)
      if (next && turn.current === ended) setOffer(next)
    } catch {
      // An older server, or offline; stop here.
    }
  }

  return (
    <PlayerContext.Provider value={api}>
      {children}
      <LiveLink />
      {[local, direct].map((ref, i) => (
        <audio
          key={i}
          ref={ref}
          preload="auto"
          onLoadedMetadata={(e) => {
            if (e.currentTarget !== audio.current) return
            if (audio.current && Number.isFinite(audio.current.duration)) setMediaDuration(audio.current.duration)
            if (audio.current && pendingOffset.current) audio.current.currentTime = pendingOffset.current
            if (audio.current) audio.current.playbackRate = rate
            pendingOffset.current = 0
            switching.current = false
          }}
          onTimeUpdate={(e) => e.currentTarget === audio.current && onTime()}
          onPlay={(e) => {
            if (e.currentTarget !== audio.current) return
            setPlaying(true)
            const minutes = bedtimeMinutes(readerPrefs().bedtime, new Date())
            if (minutes && !sleep && Date.now() > bedOff.current) setSleep(minutes)
          }}
          onPause={(e) => {
            // The element just put aside (see loadTrack) pauses too; that isn't the player pausing.
            if (e.currentTarget !== audio.current) return
            setPlaying(false)
            pausedAt.current = Date.now()
            void saver?.flush()
          }}
          onEnded={(e) => e.currentTarget === audio.current && void onEnded()}
          onError={(e) => {
            if (e.currentTarget !== audio.current || !e.currentTarget.getAttribute('src')) return
            // A file that is gone, a feed's server that is down: say so, not a play button that does nothing.
            switching.current = false
            setPlaying(false)
            setPlayError(true)
          }}
        />
      ))}
    </PlayerContext.Provider>
  )
}

type Panel = null | 'queue' | 'bookmarks' | 'transcript' | 'guide' | 'sleep' | 'settings'

/** The next book of the series, offered when one ends: in the bar and on the player's own page. */
export function NextOffer() {
  const p = usePlayer()
  if (!p.offer) return null
  const { workId, holdingId } = p.offer
  return (
    <NextBookCard
      key={workId}
      next={p.offer}
      // Someone who asked to stop at a chapter's end is not to be carried into another book.
      countdown={p.settings.autoNextInSeries && p.sleep?.kind !== 'chapter'}
      onPlay={() => void p.playWork(workId, holdingId)}
      onDismiss={p.dismissOffer}
    />
  )
}

/** Play, skip, place, chapter and speed: the same in the bar and on the player's own page. */
export function Transport() {
  const p = usePlayer()
  const { timeline } = p.session!
  const total = p.duration
  const ch = chapterAt(timeline, p.position)
  return (
    <>
      <div className="mp-controls">
        <button onClick={() => p.skip(-p.settings.skipBack)} aria-label={t('player.back', { seconds: String(p.settings.skipBack) })}>
          ↺{p.settings.skipBack}
        </button>
        <button className="mp-play" onClick={p.toggle} aria-label={p.playing ? t('player.pause') : t('player.play')}>
          {p.playing ? '❚❚' : '▶'}
        </button>
        <button onClick={() => p.skip(p.settings.skipForward)} aria-label={t('player.forward', { seconds: String(p.settings.skipForward) })}>
          {p.settings.skipForward}↻
        </button>
      </div>
      <input
        className="mp-seek"
        type="range"
        min={0}
        max={Math.max(1, Math.floor(total))}
        value={Math.floor(p.position)}
        onChange={(e) => p.seek(Number(e.target.value))}
        aria-label={t('player.position')}
        aria-valuetext={`${formatTime(p.position)} / ${formatTime(total)}`}
      />
      <span className="mp-time">
        {formatTime(p.position)} / {formatTime(total)}
      </span>
      {p.jumpedFrom !== null && (
        <button type="button" className="mp-undo" onClick={p.undoJump}>
          {ls('undo', { time: formatTime(p.jumpedFrom) })}
        </button>
      )}
      {timeline.chapters.length > 0 && (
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
      )}
      <label className="mp-select">
        <span className="sr">{t('player.speed')}</span>
        <select value={p.rate} onChange={(e) => p.setRate(Number(e.target.value))}>
          {(RATES.includes(p.rate) ? RATES : [...RATES, p.rate].sort((a, b) => a - b)).map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
      </label>
    </>
  )
}

/** The bar along the bottom. The player's own page has the same controls, so it is left out there. */
export function MiniPlayer({ away = false }: { away?: boolean }) {
  const p = usePlayer()
  const { client } = useApp()
  const [panel, setPanel] = useState<Panel>(null)
  const [hasGuide, setHasGuide] = useState(false)
  const [, tick] = useState(0)
  const playingBook = !!p.session?.work
  useEffect(() => {
    if (playingBook) void readingFeatures(client).then((f) => setHasGuide(!!f?.guide))
  }, [client, playingBook])
  // The panel reads the position when it asks, not on every tick of the clock.
  const positionRef = useRef(p.position)
  positionRef.current = p.position
  const guidePlace = useCallback(() => ({ position: positionRef.current }), [])
  // Keeps the sleep countdown moving.
  useEffect(() => {
    if (!p.sleep) return
    const id = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [p.sleep])
  if (!p.session || away) return null
  const { timeline } = p.session
  const ch = chapterAt(timeline, p.position)
  const toggle = (which: Panel) => setPanel((cur) => (cur === which ? null : which))
  const sleepLeft = p.sleep ? formatTime(sleepRemaining(p.sleep, timeline, p.position, p.rate)) : null
  return (
    <section className="miniplayer" aria-label={t('player.title')} onPointerDownCapture={p.wake} onKeyDownCapture={p.wake}>
      <a className="mp-title" href={p.session.link}>
        <strong>{p.session.title}</strong>
        <span>{timeline.chapters[ch]?.title ?? p.session.subtitle}</span>
      </a>
      {p.playError && (
        <p className="error" role="alert">
          {t('player.cantPlay')}
        </p>
      )}
      <Transport />
      <button onClick={p.close} aria-label={t('player.close')}>
        ✕
      </button>
      <div className="mp-more" role="group" aria-label={t('player.more')}>
        <a className="button" href={href.page('player')}>
          {panelText('player.open')}
        </a>
        <button aria-expanded={panel === 'queue'} onClick={() => toggle('queue')}>
          {t('player.upNext')}
          {p.queue.length ? ` (${p.queue.length})` : ''}
        </button>
        {p.session.work && (
          <button aria-expanded={panel === 'bookmarks'} onClick={() => toggle('bookmarks')}>
            {t('player.bookmarks')}
          </button>
        )}
        {hasGuide && p.session.work && p.session.holdingId && (
          <button aria-expanded={panel === 'guide'} onClick={() => toggle('guide')}>
            {t('guide.title')}
          </button>
        )}
        {p.session.episode?.transcriptUrl && (
          <button aria-expanded={panel === 'transcript'} onClick={() => toggle('transcript')}>
            {t('player.transcript')}
          </button>
        )}
        <button aria-expanded={panel === 'sleep'} onClick={() => toggle('sleep')}>
          {sleepLeft ? t('player.sleepLeft', { time: sleepLeft }) : t('player.sleep')}
        </button>
        <button aria-expanded={panel === 'settings'} onClick={() => toggle('settings')}>
          {t('player.settings')}
        </button>
      </div>
      <NextOffer />
      {panel && (
        <div className="mp-panel" role="region" aria-label={panel === 'guide' ? t('guide.title') : t(`player.${panel === 'queue' ? 'upNext' : panel}`)}>
          {panel === 'queue' && <QueuePanel />}
          {panel === 'bookmarks' && p.session.work && <BookmarksPanel />}
          {panel === 'transcript' && p.session.episode && <TranscriptPanel key={p.session.episode.id} episodeId={p.session.episode.id} />}
          {/* Asked again once a minute of the book has gone by, so it keeps up without asking all the time. */}
          {panel === 'guide' && p.session.holdingId && <GuidePanel key={p.session.holdingId} source={{ holdingId: p.session.holdingId, place: guidePlace }} placeKey={String(Math.floor(p.position / 60))} />}
          {panel === 'sleep' && <SleepPanel onDone={() => setPanel(null)} />}
          {panel === 'settings' && <SettingsPanel />}
        </div>
      )}
    </section>
  )
}

const TranscriptLines = memo(function TranscriptLines({ cues, current, seek }: { cues: TranscriptCue[]; current: number; seek: (at: number) => void }) {
  return (
    <ol className="plain transcript">
      {cues.map((c, i) => (
        <li key={i} aria-current={i === current ? 'true' : undefined}>
          {c.start !== null && (
            <button className="time" onClick={() => seek(c.start!)} aria-label={t('transcript.playFrom', { time: formatTime(c.start) })}>
              {formatTime(c.start)}
            </button>
          )}
          <span>
            {c.speaker && c.speaker !== cues[i - 1]?.speaker && <strong>{c.speaker}: </strong>}
            {c.text}
          </span>
        </li>
      ))}
    </ol>
  )
})

/** What is being said, following along; the time beside a line plays from there. */
export function TranscriptPanel({ episodeId }: { episodeId: string }) {
  const { client } = useApp()
  const p = usePlayer()
  const [cues, setCues] = useState<TranscriptCue[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    client.podcastTranscript(episodeId).then(
      (r) => live && setCues(r.cues),
      (e) => live && setError((e as Error).message)
    )
    return () => {
      live = false
    }
  }, [client, episodeId])
  const current = cues ? cueAt(cues, p.position) : -1
  useEffect(() => {
    const el = box.current
    const line = el?.querySelector<HTMLElement>('[aria-current]')
    const panel = el?.closest<HTMLElement>('.mp-panel, .panel-scroll')
    // Hold still while someone is reading or choosing a line.
    if (!line || !panel || panel.matches(':hover') || panel.contains(document.activeElement)) return
    panel.scrollTop += line.getBoundingClientRect().top - panel.getBoundingClientRect().top - panel.clientHeight / 3
  }, [current])
  const seekRef = useRef(p.seek)
  seekRef.current = p.seek
  const seek = useCallback((at: number) => seekRef.current(at), [])
  return (
    <div ref={box}>
      {error && (
        <p className="error" role="alert">
          {t('transcript.failed', { message: error })}
        </p>
      )}
      {cues && !cues.length && <p className="muted">{t('transcript.empty')}</p>}
      {cues && <TranscriptLines cues={cues} current={current} seek={seek} />}
    </div>
  )
}

export function QueuePanel() {
  const { client } = useApp()
  const p = usePlayer()
  const items = p.queue
  async function move(i: number, by: number) {
    const ids = items.map((x) => x.id)
    const [it] = ids.splice(i, 1)
    ids.splice(Math.max(0, Math.min(ids.length, i + by)), 0, it)
    await client.reorderQueue(ids)
    await p.refreshQueue()
  }
  if (!items.length) return <p className="muted">{t('queue.empty')}</p>
  return (
    <>
      <ol className="plain queue">
        {items.map((item, i) => (
          <li key={item.id}>
            <a href={href.work(item.workId)}>{item.work.title}</a>
            <span className="row">
              <button
                onClick={async () => {
                  await client.removeFromQueue(item.id)
                  await p.refreshQueue()
                  await p.playWork(item.workId, item.holdingId)
                }}
              >
                {t('player.play')}
              </button>
              <button disabled={i === 0} onClick={() => void move(i, -1)} aria-label={t('queue.up', { title: item.work.title })}>
                ↑
              </button>
              <button disabled={i === items.length - 1} onClick={() => void move(i, 1)} aria-label={t('queue.down', { title: item.work.title })}>
                ↓
              </button>
              <button
                onClick={async () => {
                  await client.removeFromQueue(item.id)
                  await p.refreshQueue()
                }}
                aria-label={t('queue.remove', { title: item.work.title })}
              >
                ✕
              </button>
            </span>
          </li>
        ))}
      </ol>
      <div className="row">
        <button onClick={() => void p.playNext()}>{t('queue.playNext')}</button>
        <button
          onClick={async () => {
            await client.clearQueue()
            await p.refreshQueue()
          }}
        >
          {t('queue.clear')}
        </button>
      </div>
    </>
  )
}

export function BookmarksPanel() {
  const { client } = useApp()
  const p = usePlayer()
  const session = p.session!
  const [list, setList] = useState<Annotation[] | null>(null)
  const [note, setNote] = useState('')
  const [editing, setEditing] = useState<{ id: string; note: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    client.annotations(session.work!.id).then(
      (r) => setList(r.annotations.filter((a) => a.kind === 'bookmark' && locatorSeconds(a.locator) !== null).sort((a, b) => locatorSeconds(a.locator)! - locatorSeconds(b.locator)!)),
      (e) => setError((e as Error).message)
    )
  }, [client, session.work!.id])
  useEffect(load, [load])
  const add = async (locator: string, at: number) => {
    setError(null)
    try {
      await client.addAnnotation({ workId: session.work!.id, holdingId: session.holdingId ?? undefined, kind: 'bookmark', locator, note: note.trim() || undefined, text: session.timeline.chapters[chapterAt(session.timeline, at)]?.title })
      setNote('')
      load()
    } catch (err) {
      setError((err as Error).message)
    }
  }
  return (
    <>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          void add(audioLocator(p.position), p.position)
        }}
      >
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('bookmarks.notePlaceholder')} aria-label={t('bookmarks.note')} />
        <button type="submit">{t('bookmarks.add', { time: formatTime(p.position) })}</button>
      </form>
      <ClipButtons onClip={add} />
      {error && <p className="error">{t('error.generic', { message: error })}</p>}
      {list?.length === 0 && <p className="muted">{t('bookmarks.none')}</p>}
      <ul className="plain">
        {list?.map((b) => {
          const at = locatorSeconds(b.locator)!
          const end = locatorEnd(b.locator)
          return (
            <li key={b.id} className="note">
              <span className="row">
                {end === null ? <button onClick={() => p.seek(at)}>{formatTime(at)}</button> : <ClipActions from={at} to={end} onError={setError} />}
                <span className="muted">{b.text}</span>
              </span>
              {editing?.id === b.id ? (
                <form
                  className="row"
                  onSubmit={async (e) => {
                    e.preventDefault()
                    await client.updateAnnotation(b.id, { note: editing.note })
                    setEditing(null)
                    load()
                  }}
                >
                  <input value={editing.note} onChange={(e) => setEditing({ id: b.id, note: e.target.value })} aria-label={t('bookmarks.note')} autoFocus />
                  <button type="submit">{t('common.save')}</button>
                </form>
              ) : (
                b.note && <span>{b.note}</span>
              )}
              <span className="row">
                <button onClick={() => setEditing({ id: b.id, note: b.note ?? '' })}>{t('bookmarks.editNote')}</button>
                <button
                  onClick={async () => {
                    await client.deleteAnnotation(b.id)
                    load()
                  }}
                >
                  {t('common.delete')}
                </button>
              </span>
            </li>
          )
        })}
      </ul>
    </>
  )
}

export function SleepPanel({ onDone }: { onDone: () => void }) {
  const p = usePlayer()
  const pick = (c: 'off' | 'chapter' | number) => {
    p.setSleep(c)
    onDone()
  }
  const { bedtime } = useReaderPrefs()
  const setBed = (patch: Partial<typeof bedtime>) => setReaderPrefs({ bedtime: { ...bedtime, ...patch } })
  return (
    <>
      <div className="row wrap">
        {p.sleep && <button onClick={() => pick('off')}>{t('player.sleepOff')}</button>}
        {p.sleep?.kind === 'minutes' && <button onClick={() => p.setSleep((p.sleep as { minutes: number }).minutes)}>{t('player.sleepRestart')}</button>}
        <button onClick={() => pick('chapter')}>{t('player.sleepChapter')}</button>
        {SLEEP_MINUTES.map((m) => (
          <button key={m} onClick={() => pick(m)}>
            {t('player.sleepMinutes', { minutes: String(m) })}
          </button>
        ))}
      </div>
      <div className="bedtime">
        <label>
          <input type="checkbox" checked={bedtime.on} onChange={(e) => setBed({ on: e.target.checked })} /> {ls('bed')}
        </label>
        {bedtime.on && (
          <>
            <div className="evening-hours">
              <label>
                {ev('from')}
                <input type="time" value={bedtime.from} onChange={(e) => e.target.value && setBed({ from: e.target.value })} />
              </label>
              <label>
                {ev('to')}
                <input type="time" value={bedtime.to} onChange={(e) => e.target.value && setBed({ to: e.target.value })} />
              </label>
              <label>
                {ls('bed.after')}
                <select value={bedtime.minutes} onChange={(e) => setBed({ minutes: Number(e.target.value) })}>
                  {SLEEP_MINUTES.map((m) => (
                    <option key={m} value={m}>
                      {ls('bed.minutes', { count: m })}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="muted small">{ls('bed.hint')}</p>
          </>
        )}
      </div>
    </>
  )
}

export function SettingsPanel() {
  const p = usePlayer()
  const s = p.settings
  const [castError, setCastError] = useState<string | null>(null)
  return (
    <div className="settings">
      {p.cast ? (
        (p.cast.available || p.cast.connected) && (
          <p>
            <button type="button" aria-pressed={p.cast.connected} onClick={() => void p.cast!.choose().then(() => setCastError(null), (e: Error) => setCastError(e.message))}>
              {ls(p.cast.connected ? 'cast.on' : 'cast')}
            </button>
          </p>
        )
      ) : (
        <p className="muted small">{ls('cast.boosted')}</p>
      )}
      {castError && (
        <p className="error" role="alert">
          {castError}
        </p>
      )}
      <fieldset>
        <legend>{t('player.thisBook')}</legend>
        <label>
          {t('player.boost')}
          <select value={p.boostUnavailable ? 1 : s.volumeBoost} disabled={p.boostUnavailable} title={p.boostUnavailable ? t('player.boostStreamed') : undefined} onChange={(e) => void p.saveSettings({ volumeBoost: Number(e.target.value) }, 'book')}>
            {BOOSTS.map((b) => (
              <option key={b} value={b}>
                {b === 1 ? t('player.boostOff') : `${b}×`}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={s.skipSilence} onChange={(e) => void p.saveSettings({ skipSilence: e.target.checked }, 'book')} />
          {t('player.skipSilence')}
          {s.skipSilence && p.pausesReady === false && <span className="muted"> {t('player.findingPauses')}</span>}
        </label>
        <label>
          <input type="checkbox" checked={!!s.evenLoudness && !p.boostUnavailable} disabled={p.boostUnavailable} onChange={(e) => void p.saveSettings({ evenLoudness: e.target.checked }, 'book')} />
          {ls('even')}
        </label>
        <button onClick={() => void p.saveSettings({ speed: null, volumeBoost: null, skipSilence: null, evenLoudness: null }, 'book')}>{t('player.useDefaults')}</button>
      </fieldset>
      <fieldset>
        <legend>{t('player.everyBook')}</legend>
        <button onClick={() => void p.saveSettings({ speed: s.speed, volumeBoost: s.volumeBoost, skipSilence: s.skipSilence, evenLoudness: !!s.evenLoudness }, 'default')}>{t('player.makeDefault')}</button>
        <label>
          <input type="checkbox" checked={s.smartRewind} onChange={(e) => void p.saveSettings({ smartRewind: e.target.checked }, 'default')} />
          {t('player.smartRewind')}
        </label>
        <label>
          <input type="checkbox" checked={s.autoAdvance} onChange={(e) => void p.saveSettings({ autoAdvance: e.target.checked }, 'default')} />
          {t('player.autoAdvance')}
        </label>
        <label>
          <input type="checkbox" checked={s.autoNextInSeries} onChange={(e) => void p.saveSettings({ autoNextInSeries: e.target.checked }, 'default')} />
          {t('player.autoNextInSeries')}
        </label>
        <label>
          {t('player.skipBackSetting')}
          <select value={s.skipBack} onChange={(e) => void p.saveSettings({ skipBack: Number(e.target.value) }, 'default')}>
            {[10, 15, 30, 45, 60].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('player.skipForwardSetting')}
          <select value={s.skipForward} onChange={(e) => void p.saveSettings({ skipForward: Number(e.target.value) }, 'default')}>
            {[10, 15, 30, 45, 60].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
    </div>
  )
}
