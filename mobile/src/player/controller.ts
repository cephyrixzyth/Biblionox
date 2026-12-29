import {
  DEFAULT_LISTENING,
  NEXT_BOOK_COUNTDOWN,
  boostDb,
  chapterAt,
  episodeSkip,
  extendSleep,
  locate,
  pauseSkip,
  sleepDue,
  sleepFade,
  smartRewindSeconds,
  type BiblionoxClient,
  type EpisodeSkips,
  type ListeningSettings,
  type NextInSeries,
  type NextUp,
  type Pause,
  type SleepTimer
} from '@biblionox/api-client'
import { useSyncExternalStore } from 'react'
import { Equalizer, PlayerQueue, TrackPlayer, type TrackItem } from 'react-native-nitro-player'
import { bookDone, tidyDownloads } from '../downloadRules'
import { localFile } from '../downloads'
import { bestPosition, episodeSaver, localPosition, progressSaver, type ProgressSaver } from '../progress'
import { kv } from '../storage'
import { audioBook, audioHoldings, episodeTimeline, resumeTarget, trackId, type AudioBook } from './book'
import { listenForShake } from './shake'

export const SKIP_SECONDS = 30
const PLAYLISTS_KEY = 'player.playlists'
const SPEED_KEY = 'player.speed'
const SETTINGS_KEY = 'player.settings.'
const DEFAULTS_KEY = 'player.settings'
const SKIPS_KEY = 'player.skips.'
const PAUSES_KEY = 'player.pauses.'

export type Sleep = SleepTimer
type SettingsPatch = Partial<Record<keyof ListeningSettings, number | boolean | null>>

export interface PlayerSnapshot {
  book: AudioBook | null
  /** Seconds into the whole book. */
  position: number
  playing: boolean
  buffering: boolean
  speed: number
  sleep: Sleep
  /** The settings in use for this book: synced from the server, kept on the phone for offline use. */
  settings: ListeningSettings
  /** Skip silence's pause map: null while unknown, false while the server finds the pauses. */
  pausesReady: boolean | null
  /** The next book of a series, offered when one ends; with a countdown, the time it starts itself. */
  offer: { next: NextInSeries; at: number | null } | null
}

const startSettings = { ...DEFAULT_LISTENING, ...kv.get<Partial<ListeningSettings>>(DEFAULTS_KEY, {}), speed: kv.get(SPEED_KEY, 1) }
let state: PlayerSnapshot = { book: null, position: 0, playing: false, buffering: false, speed: startSettings.speed, sleep: null, settings: startSettings, pausesReady: null, offer: null }
const listeners = new Set<() => void>()
let client: BiblionoxClient | null = null
let saver: ProgressSaver | null = null
let trackStart = 0
/** What this person skips of the show playing: its opening from the start only, its ending once. */
let skips: { holdingId: string; parts: EpisodeSkips; start: boolean; end: boolean } | null = null
/** Set while this app itself starts a book, so a car-started track isn't mistaken for one. */
let starting: { holdingId: string; until: number } | null = null
/** Above zero while the player is being moved to another track or book. */
let switching = 0
let sleepTimer: ReturnType<typeof setTimeout> | null = null
let stopShake: (() => void) | null = null
/** The share of the normal volume in use: below 1 while a sleep timer eases the sound down. */
let loudness = 1
/** The timer someone touched the player during: it still stops, without fading again. */
let held: Sleep = null
let pausedAt: number | null = null
let pauses: Pause[] | null = null
let pauseRetry: ReturnType<typeof setTimeout> | null = null
/** Set while a finished book hands over to the next one, so the end is handled once. */
let ending = false
let offerTimer: ReturnType<typeof setTimeout> | null = null
const known = new Map<string, AudioBook>()

function set(patch: Partial<PlayerSnapshot>) {
  state = { ...state, ...patch }
  for (const l of listeners) l()
}

export function usePlayer(): PlayerSnapshot {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state
  )
}

export const playerState = () => state

/** Track entries for a book: saved files play from the device, the rest stream from the server. */
export function tracksFor(c: BiblionoxClient, book: AudioBook): TrackItem[] {
  return book.timeline.tracks.map((tr, i) => ({
    id: trackId(book.holdingId, tr.file.id),
    title: book.timeline.tracks.length > 1 ? `${book.title} (${i + 1}/${book.timeline.tracks.length})` : book.title,
    artist: book.author,
    album: book.title,
    duration: tr.duration,
    url: localFile(tr.file.id)?.uri ?? c.fileUrl(tr.file),
    artwork: null,
    extraPayload: { holdingId: book.holdingId, workId: book.workId, start: tr.start, index: i }
  }))
}

const saverFor = (c: BiblionoxClient, book: AudioBook) => (book.episode ? episodeSaver(c, book.episode.id) : progressSaver(c, book.holdingId))

/** Episodes come and go, so only the one playing keeps its player playlist. */
async function dropOldEpisodes(playing: string) {
  const ids = kv.get<Record<string, string>>(PLAYLISTS_KEY, {})
  const old = Object.entries(ids).filter(([key]) => key.startsWith('episode:') && key !== playing)
  kv.set(PLAYLISTS_KEY, Object.fromEntries(Object.entries(ids).filter(([key]) => !old.some(([o]) => o === key))))
  for (const [, id] of old) {
    try {
      await PlayerQueue.deletePlaylist(id)
    } catch {
      // Already gone.
    }
  }
}

/** One player playlist per book, reused across launches so car screens can list it. */
export async function ensurePlaylist(c: BiblionoxClient, book: AudioBook): Promise<string> {
  known.set(book.holdingId, book)
  const ids = kv.get<Record<string, string>>(PLAYLISTS_KEY, {})
  let id = ids[book.holdingId]
  const existing = id ? PlayerQueue.getPlaylist(id) : null
  const tracks = tracksFor(c, book)
  if (!existing) {
    id = await PlayerQueue.createPlaylist(book.title, book.author)
    kv.set(PLAYLISTS_KEY, { ...ids, [book.holdingId]: id })
  } else {
    const same = existing.tracks.length === tracks.length && existing.tracks.every((t, i) => t.url === tracks[i].url)
    if (same) return id
    await PlayerQueue.removeTracksFromPlaylist(id, existing.tracks.map((t) => t.id))
  }
  await PlayerQueue.addTracksToPlaylist(id, tracks)
  return id
}

let startingBook: Promise<unknown> = Promise.resolve()

/**
 * Plays a book from a position in seconds (default: where it was left). Starts are taken one at
 * a time, in the order they were asked for: two taps in a row used to run side by side and could
 * leave the screen showing one book while the other played.
 */
export function playBook(c: BiblionoxClient, book: AudioBook, from?: number): Promise<void> {
  const mine = startingBook.then(() => startBook(c, book, from))
  startingBook = mine.catch(() => undefined)
  return mine
}

async function startBook(c: BiblionoxClient, book: AudioBook, from?: number) {
  attach(c)
  reopen = false
  dismissOffer()
  await saver?.flush()
  const playlistId = await ensurePlaylist(c, book)
  const start = from ?? localPosition(book.holdingId)?.positionSec ?? 0
  // Some feeds leave an episode's length out; then the saved place stands as it is.
  const at = locate(book.timeline, book.timeline.duration || !book.episode ? Math.min(start, Math.max(0, book.timeline.duration - 1)) : start)
  starting = { holdingId: book.holdingId, until: Date.now() + 4000 }
  saver = saverFor(c, book)
  trackStart = book.timeline.tracks[at.index]?.start ?? 0
  ending = false
  pausedAt = null
  skips = null
  const cached = { ...state.settings, ...kv.get<Partial<ListeningSettings>>(SETTINGS_KEY + book.workId, {}) }
  set({ book, position: start, buffering: true, settings: cached, speed: cached.speed })
  switching++
  try {
    await PlayerQueue.loadPlaylist(playlistId, at.index)
    await TrackPlayer.playSong(trackId(book.holdingId, book.timeline.tracks[at.index].file.id), playlistId)
    if (at.offset > 0.5) await TrackPlayer.seek(at.offset)
  } catch (err) {
    // The player refused the book: don't leave the screen saying it is loading.
    set({ buffering: false })
    throw err
  } finally {
    switching--
  }
  await TrackPlayer.setPlaybackSpeed(state.speed)
  await TrackPlayer.play()
  void applyBoost(cached.volumeBoost)
  void loadSettings(c, book)
  if (book.episode) {
    void dropOldEpisodes(book.holdingId)
    void loadChapters(c, book)
    void loadSkips(c, book, start < 1)
  }
}

/** Finds what the person skips of this show; kept on the phone, so it holds offline too. */
async function loadSkips(c: BiblionoxClient, played: AudioBook, fromStart: boolean) {
  if (!played.episode) return
  const key = SKIPS_KEY + played.episode.podcastId
  let parts = kv.get<EpisodeSkips>(key, { start: 0, end: 0 })
  try {
    parts = await c.podcastSkips(played.episode.podcastId)
    kv.set(key, parts)
  } catch {
    // Offline, or an older server: what was kept last.
  }
  if (state.book?.holdingId === played.holdingId) skips = { holdingId: played.holdingId, parts, start: fromStart, end: true }
}

/** Fetches an episode's chapters once it plays, and puts them on the player. */
async function loadChapters(c: BiblionoxClient, played: AudioBook) {
  if (!played.episode || played.episode.chapters) return
  try {
    const { chapters } = await c.podcastChapters(played.episode.id)
    const book = state.book
    if (!chapters?.length || !book?.episode || book.holdingId !== played.holdingId) return
    const next = { ...book, episode: { ...book.episode, chapters }, timeline: episodeTimeline(book.timeline.tracks[0].file, book.timeline.duration, chapters) }
    known.set(next.holdingId, next)
    set({ book: next })
  } catch {
    // Offline, or an older server: the episode plays as one piece.
  }
}

/** Fetches this book's settings from the server and applies them. Offline, the phone's copy stands. */
async function loadSettings(c: BiblionoxClient, book: AudioBook) {
  try {
    // The server keeps settings for books; a show's own choices are kept on this phone.
    const { effective } = await c.listeningSettings(book.episode ? undefined : book.workId)
    if (state.book?.holdingId !== book.holdingId) return
    await useSettings(book, book.episode ? { ...effective, ...kv.get<Partial<ListeningSettings>>(SETTINGS_KEY + book.workId, {}) } : effective)
  } catch {
    // Keep what the phone had.
  }
  void loadPauses(c, book)
}

async function useSettings(book: AudioBook, settings: ListeningSettings) {
  if (!book.episode) kv.set(SETTINGS_KEY + book.workId, settings)
  const speedChanged = settings.speed !== state.speed
  set({ settings, speed: settings.speed })
  if (speedChanged) await TrackPlayer.setPlaybackSpeed(settings.speed)
  await applyBoost(settings.volumeBoost)
}

/** Louder than the recording, through the equaliser: every band raised by the same amount. */
async function applyBoost(boost: number) {
  try {
    if (boost <= 1) return void (Equalizer.isEnabled() && (await Equalizer.setEnabled(false)))
    await Equalizer.setEnabled(true)
    await Equalizer.setAllBandGains(Array(10).fill(Math.min(12, boostDb(boost))))
  } catch {
    // No equaliser on this device.
  }
}

/** Skip silence jumps over the pauses the server found in the book; it asks for them if needed. */
async function loadPauses(c: BiblionoxClient, book: AudioBook, asked = false) {
  if (pauseRetry) clearTimeout(pauseRetry)
  pauseRetry = null
  pauses = book.episode ? null : kv.get<Pause[] | null>(PAUSES_KEY + book.holdingId, null)
  if (book.episode || !state.settings.skipSilence) return set({ pausesReady: null })
  if (pauses) return set({ pausesReady: true })
  try {
    const r = await c.pauses(book.holdingId)
    if (state.book?.holdingId !== book.holdingId) return
    if (r.ready) {
      pauses = r.silences
      kv.set(PAUSES_KEY + book.holdingId, r.silences)
      return set({ pausesReady: true })
    }
    set({ pausesReady: false })
    if (!asked) await c.findPauses(book.holdingId)
    pauseRetry = setTimeout(() => void loadPauses(c, book, true), 15_000)
  } catch {
    set({ pausesReady: null })
  }
}

/** Saves settings for this book (speed, boost, skip silence) or as the defaults for every book. */
export async function saveSettings(patch: SettingsPatch, scope: 'book' | 'default') {
  const book = state.book
  const shown = { ...state.settings, ...(Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null)) as Partial<ListeningSettings>) }
  if (book) await useSettings(book, shown)
  else set({ settings: shown })
  if (scope === 'default') kv.set(DEFAULTS_KEY, { ...kv.get<Partial<ListeningSettings>>(DEFAULTS_KEY, {}), ...patch })
  if (book?.episode && scope === 'book') {
    const own = { ...kv.get<SettingsPatch>(SETTINGS_KEY + book.workId, {}), ...patch }
    kv.set(SETTINGS_KEY + book.workId, Object.fromEntries(Object.entries(own).filter(([, v]) => v !== null)))
    if (client) await loadSettings(client, book)
    return
  }
  if (!client) return
  try {
    await client.saveListeningSettings(patch, scope === 'book' ? book?.workId : undefined)
    if (book && !book.episode) await useSettings(book, (await client.listeningSettings(book.workId)).effective)
  } catch {
    // Kept on the phone until the server can be reached.
  }
  if (book && 'skipSilence' in patch && client) void loadPauses(client, book)
}

function setLoudness(share: number) {
  if (share === loudness) return
  loudness = share
  void TrackPlayer.setVolume(Math.round(share * 100))
}

/** Someone is using the player: a sleep timer's fading sound comes back to normal at once. */
export function wake() {
  if (loudness === 1) return
  held = state.sleep
  setLoudness(1)
}

/** The server's address changed while a book was paused: its files have to be opened again. */
let reopen = false

/** The app now uses another address of the server. A book that streams goes on from there. */
export async function addressMoved(c: BiblionoxClient): Promise<void> {
  const book = state.book
  if (!book || book.timeline.tracks.every((tr) => localFile(tr.file.id))) return
  if (state.playing || state.buffering) await playBook(c, book, state.position).catch(() => undefined)
  else reopen = true
}

export async function togglePlay() {
  wake()
  if (state.playing) return TrackPlayer.pause()
  // Back a little after a pause, so you pick up the thread.
  if (state.settings.smartRewind && pausedAt) {
    const back = smartRewindSeconds(Date.now() - pausedAt)
    if (back) await seekBook(state.position - back)
  }
  pausedAt = null
  dismissOffer()
  if (reopen && client && state.book) return playBook(client, state.book, state.position)
  await TrackPlayer.play()
}

/** Starts the next book in Up next; the one playing now leaves the list if it was on it. */
export async function playNext(finished?: string): Promise<boolean> {
  if (!client) return false
  const c = client
  const { next } = await c.advanceQueue(finished)
  if (next) await playWorkCopy(next)
  return !!next
}

export function dismissOffer() {
  if (offerTimer) clearTimeout(offerTimer)
  offerTimer = null
  if (state.offer) set({ offer: null })
}

export async function playOffer() {
  const next = state.offer?.next
  dismissOffer()
  if (next) await playWorkCopy(next)
}

async function offerNextInSeries(c: BiblionoxClient, done: AudioBook) {
  const { next } = await c.nextInSeries(done.workId)
  // Something else may have been started while the server was asked.
  if (!next || state.book?.holdingId !== done.holdingId || state.playing) return
  // Someone who asked to stop at a chapter's end is not to be carried into another book.
  const auto = state.settings.autoNextInSeries && state.sleep?.kind !== 'chapter'
  set({ offer: { next, at: auto ? Date.now() + NEXT_BOOK_COUNTDOWN * 1000 : null } })
  if (auto) offerTimer = setTimeout(() => void playOffer().catch(() => undefined), NEXT_BOOK_COUNTDOWN * 1000)
}

/** Loads a book and plays its audiobook copy from where it was left. */
export async function playWorkCopy(next: NextUp) {
  if (!client) return
  const c = client
  const work = await c.work(next.workId)
  const holding = audioHoldings(work).find((h) => h.id === next.holdingId) ?? audioHoldings(work)[0]
  if (!holding) return
  // The newer of the server's place and this phone's: the phone may hold one saved while offline.
  const p = work.progress?.[holding.id]
  const place = bestPosition(holding.id, p)
  await playBook(c, audioBook(work, holding), p?.finished && place.positionSec === p.positionSec ? 0 : (place.positionSec ?? 0))
}

/** The last track ran out: mark the book finished, then go on to Up next. */
export async function bookEnded() {
  const book = state.book
  if (!book || ending) return
  ending = true
  saver?.update({ fraction: 1, positionSec: book.timeline.duration, finished: true })
  await saver?.flush()
  if (!book.episode) {
    bookDone(book.holdingId)
    if (client) void tidyDownloads(client, book.holdingId).catch(() => undefined)
  }
  // Up next holds books; an episode ending stops here.
  if (book.episode || !client) return
  const c = client
  try {
    if (state.settings.autoAdvance) {
      if (await playNext(book.workId)) return
    } else if ((await c.queue()).items.some((i) => i.workId !== book.workId)) {
      // Up next comes first, even when it doesn't start by itself.
      return
    }
  } catch {
    // Up next can't be reached; the series may still have something.
  }
  try {
    await offerNextInSeries(c, book)
  } catch {
    // Offline, or an older server: stop here.
  }
}

/** Seeks to a place in the whole book, moving between tracks when needed. */
export async function seekBook(seconds: number) {
  const book = state.book
  if (!book) return
  const target = Math.max(0, book.timeline.duration || !book.episode ? Math.min(seconds, book.timeline.duration - 0.5) : seconds)
  const at = locate(book.timeline, target)
  const start = book.timeline.tracks[at.index].start
  // Going back into a book that had ended: its next ending counts again.
  if (book.timeline.duration > 0 && target < book.timeline.duration - 5) ending = false
  if (start !== trackStart) {
    starting = { holdingId: book.holdingId, until: Date.now() + 4000 }
    trackStart = start
    switching++
    try {
      await TrackPlayer.skipToIndex(at.index)
      await TrackPlayer.seek(at.offset)
    } finally {
      switching--
    }
  } else {
    await TrackPlayer.seek(at.offset)
  }
  set({ position: target })
  record(target)
}

export const skip = (delta: number) => (wake(), seekBook(state.position + delta))

/** Sets the speed and keeps it for this book. */
export async function setSpeed(speed: number) {
  kv.set(SPEED_KEY, speed)
  set({ speed })
  await TrackPlayer.setPlaybackSpeed(speed)
  await saveSettings({ speed }, 'book')
}

function sleepNow() {
  void TrackPlayer.pause()
  setSleepTimer(null)
}

function setSleepTimer(sleep: Sleep) {
  if (sleepTimer) clearTimeout(sleepTimer)
  sleepTimer = null
  if (sleep?.kind === 'minutes') sleepTimer = setTimeout(sleepNow, Math.max(0, sleep.until - Date.now()))
  // While a timer runs, a shake starts it again.
  if (sleep && state.settings.shakeToExtend) {
    stopShake ??= listenForShake(() => {
      if (state.sleep) setSleepTimer(extendSleep(state.sleep))
    })
  } else {
    stopShake?.()
    stopShake = null
  }
  // Stopped, switched off or given more time: the normal volume comes back.
  setLoudness(1)
  set({ sleep })
}

export function setSleep(sleep: 'off' | 'chapter' | number) {
  if (sleep === 'off') return setSleepTimer(null)
  if (sleep === 'chapter') {
    const book = state.book
    return setSleepTimer(book ? { kind: 'chapter', chapter: chapterAt(book.timeline, state.position) } : null)
  }
  setSleepTimer({ kind: 'minutes', minutes: sleep, until: Date.now() + sleep * 60_000 })
}

function record(position: number) {
  const book = state.book
  if (!book || !saver) return
  const total = book.timeline.duration
  // An episode stopped at its ending has been heard; a place inside the ending keeps it so.
  const heard = skips?.holdingId === book.holdingId && !skips.end
  saver.update({ fraction: total ? Math.min(1, position / total) : 0, positionSec: position, finished: total > 0 && position >= total - (heard ? Math.max(5, skips!.parts.end) : 5) })
}

function onProgress(offset: number, length = 0) {
  let book = state.book
  if (!book) return
  // While another track or book is being started, the times still arriving belong to the one
  // being left; counted from the new start they would save a place nobody was at.
  if (switching) return
  // The timer is also checked here: a phone can hold back timers while the screen is off.
  if (state.sleep?.kind === 'minutes' && Date.now() >= state.sleep.until) return sleepNow()
  // Feeds often give an episode's length wrong or not at all; the audio itself knows.
  if (book.episode && length > 0 && Math.abs(length - book.timeline.duration) > 1) {
    book = { ...book, timeline: episodeTimeline(book.timeline.tracks[0].file, length, book.episode.chapters) }
    known.set(book.holdingId, book)
    set({ book })
  }
  const position = trackStart + offset
  set({ position })
  record(position)
  if (state.sleep?.kind === 'chapter' && sleepDue(state.sleep, book.timeline, position)) return sleepNow()
  if (state.sleep && state.playing && held !== state.sleep) setLoudness(sleepFade(state.sleep, book.timeline, position, state.speed))
  if (skips?.holdingId === book.holdingId) {
    const step = episodeSkip({ start: skips.start ? skips.parts.start : 0, end: skips.end ? skips.parts.end : 0 }, position, book.timeline.duration)
    skips.start = false
    if (step && 'to' in step) return void seekBook(step.to)
    if (step) {
      skips.end = false
      void TrackPlayer.pause()
      return void bookEnded()
    }
  }
  if (state.settings.skipSilence && pauses && state.playing) {
    const to = pauseSkip(pauses, position)
    if (to !== null) return void seekBook(to)
  }
  const last = book.timeline.tracks.length - 1
  if (trackStart === (book.timeline.tracks[last]?.start ?? 0) && book.timeline.duration > 0 && position >= book.timeline.duration - 0.75) void bookEnded()
}

function onTrack(track: TrackItem, reason?: string) {
  const payload = (track.extraPayload ?? {}) as { holdingId?: string; start?: number; index?: number }
  if (!payload.holdingId) return
  trackStart = Number(payload.start ?? 0)
  const ours = starting && starting.holdingId === payload.holdingId && Date.now() < starting.until
  starting = null
  const book = known.get(payload.holdingId) ?? state.book
  if (!book || book.holdingId !== payload.holdingId) return
  if (state.book?.holdingId !== book.holdingId) {
    void saver?.flush()
    saver = client ? saverFor(client, book) : null
    set({ book })
  }
  // Started from a car screen or the system's media controls: go back to the saved place.
  if (!ours && reason === 'user_action') {
    const target = resumeTarget(book.timeline, localPosition(book.holdingId)?.positionSec ?? null, Number(payload.index ?? 0))
    if (target > trackStart + 1) void seekBook(target)
  }
}

let attached = false

/** Hooks the player's events up once; safe to call again with a new client after signing in. */
export function attach(c: BiblionoxClient) {
  client = c
  if (attached) return
  attached = true
  void TrackPlayer.configure({
    androidAutoEnabled: true,
    carPlayEnabled: true,
    showInNotification: true,
    remoteSkipForwardInterval: SKIP_SECONDS,
    remoteSkipBackwardInterval: SKIP_SECONDS,
    preferRemoteSkipIntervals: true,
    androidStopOnTaskRemoved: false
  })
  TrackPlayer.onPlaybackProgressChange((position, length) => onProgress(position, length))
  TrackPlayer.onChangeTrack((track, reason) => onTrack(track, reason))
  TrackPlayer.onPlaybackStateChange((s, reason) => {
    set({ playing: s === 'playing', buffering: s === 'buffering' })
    if (s === 'paused' || s === 'stopped') {
      pausedAt = Date.now()
      // Paused from the lock screen or a headset while the sound was fading.
      wake()
      void saver?.flush()
    }
    if (s === 'stopped' && reason === 'end') void bookEnded()
  })
}

/** Lets car screens start books the phone UI hasn't opened this session. */
export function remember(book: AudioBook) {
  known.set(book.holdingId, book)
}

export function knownBook(holdingId: string): AudioBook | null {
  return known.get(holdingId) ?? null
}
