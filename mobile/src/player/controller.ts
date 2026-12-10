import { chapterAt, locate, type BiblionoxClient } from '@biblionox/api-client'
import { useSyncExternalStore } from 'react'
import { PlayerQueue, TrackPlayer, type TrackItem } from 'react-native-nitro-player'
import { localFile } from '../downloads'
import { localPosition, progressSaver, type ProgressSaver } from '../progress'
import { kv } from '../storage'
import { resumeTarget, trackId, type AudioBook } from './book'

export const SKIP_SECONDS = 30
const PLAYLISTS_KEY = 'player.playlists'
const SPEED_KEY = 'player.speed'

export type Sleep = null | { kind: 'minutes'; until: number } | { kind: 'chapter'; chapter: number }

export interface PlayerSnapshot {
  book: AudioBook | null
  /** Seconds into the whole book. */
  position: number
  playing: boolean
  buffering: boolean
  speed: number
  sleep: Sleep
}

let state: PlayerSnapshot = { book: null, position: 0, playing: false, buffering: false, speed: kv.get(SPEED_KEY, 1), sleep: null }
const listeners = new Set<() => void>()
let client: BiblionoxClient | null = null
let saver: ProgressSaver | null = null
let trackStart = 0
/** Set while this app itself starts a book, so a car-started track isn't mistaken for one. */
let starting: { holdingId: string; until: number } | null = null
let sleepTimer: ReturnType<typeof setTimeout> | null = null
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

/** Plays a book from a position in seconds (default: where it was left). */
export async function playBook(c: BiblionoxClient, book: AudioBook, from?: number) {
  attach(c)
  await saver?.flush()
  const playlistId = await ensurePlaylist(c, book)
  const start = from ?? localPosition(book.holdingId)?.positionSec ?? 0
  const at = locate(book.timeline, Math.min(start, Math.max(0, book.timeline.duration - 1)))
  starting = { holdingId: book.holdingId, until: Date.now() + 4000 }
  saver = progressSaver(c, book.holdingId)
  trackStart = book.timeline.tracks[at.index]?.start ?? 0
  set({ book, position: start, buffering: true })
  await PlayerQueue.loadPlaylist(playlistId, at.index)
  await TrackPlayer.playSong(trackId(book.holdingId, book.timeline.tracks[at.index].file.id), playlistId)
  if (at.offset > 0.5) await TrackPlayer.seek(at.offset)
  await TrackPlayer.setPlaybackSpeed(state.speed)
  await TrackPlayer.play()
}

export async function togglePlay() {
  if (state.playing) await TrackPlayer.pause()
  else await TrackPlayer.play()
}

/** Seeks to a place in the whole book, moving between tracks when needed. */
export async function seekBook(seconds: number) {
  const book = state.book
  if (!book) return
  const target = Math.max(0, Math.min(seconds, book.timeline.duration - 0.5))
  const at = locate(book.timeline, target)
  const start = book.timeline.tracks[at.index].start
  if (start !== trackStart) {
    starting = { holdingId: book.holdingId, until: Date.now() + 4000 }
    trackStart = start
    await TrackPlayer.skipToIndex(at.index)
  }
  await TrackPlayer.seek(at.offset)
  set({ position: target })
  record(target)
}

export const skip = (delta: number) => seekBook(state.position + delta)

export async function setSpeed(speed: number) {
  kv.set(SPEED_KEY, speed)
  set({ speed })
  await TrackPlayer.setPlaybackSpeed(speed)
}

export function setSleep(sleep: 'off' | 'chapter' | number) {
  if (sleepTimer) clearTimeout(sleepTimer)
  sleepTimer = null
  if (sleep === 'off') return set({ sleep: null })
  if (sleep === 'chapter') {
    const book = state.book
    return set({ sleep: book ? { kind: 'chapter', chapter: chapterAt(book.timeline, state.position) } : null })
  }
  const ms = sleep * 60_000
  sleepTimer = setTimeout(() => {
    void TrackPlayer.pause()
    set({ sleep: null })
  }, ms)
  set({ sleep: { kind: 'minutes', until: Date.now() + ms } })
}

function record(position: number) {
  const book = state.book
  if (!book || !saver) return
  const total = book.timeline.duration
  saver.update({ fraction: total ? Math.min(1, position / total) : 0, positionSec: position, finished: total > 0 && position >= total - 5 })
}

function onProgress(offset: number) {
  const book = state.book
  if (!book) return
  const position = trackStart + offset
  set({ position })
  record(position)
  const sleep = state.sleep
  if (sleep?.kind === 'chapter') {
    const ch = book.timeline.chapters[sleep.chapter]
    if (ch && position >= ch.end - 0.5) {
      void TrackPlayer.pause()
      set({ sleep: null })
    }
  }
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
    saver = client ? progressSaver(client, book.holdingId) : null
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
  TrackPlayer.onPlaybackProgressChange((position) => onProgress(position))
  TrackPlayer.onChangeTrack((track, reason) => onTrack(track, reason))
  TrackPlayer.onPlaybackStateChange((s) => {
    set({ playing: s === 'playing', buffering: s === 'buffering' })
    if (s === 'paused' || s === 'stopped') void saver?.flush()
  })
}

/** Lets car screens start books the phone UI hasn't opened this session. */
export function remember(book: AudioBook) {
  known.set(book.holdingId, book)
}

export function knownBook(holdingId: string): AudioBook | null {
  return known.get(holdingId) ?? null
}
