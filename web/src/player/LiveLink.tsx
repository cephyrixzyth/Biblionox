import { useEffect, useRef } from 'react'
import { api, ToolsError } from '../tools/api'
import { deviceName, HERE, placeNow, type Command, type PlayerState, type RoomState } from './live'
import { usePlayer } from './Player'

const rest = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const id = setTimeout(done, ms)
    signal.addEventListener('abort', () => (clearTimeout(id), done()))
  })

/** Asks again and again, waiting longer after each failure, until it is stopped or `each` says no. */
async function keepAsking(signal: AbortSignal, each: () => Promise<boolean>) {
  for (let failed = 0; !signal.aborted; ) {
    try {
      if (!(await each())) return
      failed = 0
    } catch {
      if (!signal.aborted) await rest(Math.min(60_000, 5000 * 2 ** failed++), signal)
    }
  }
}

/** Seconds two people may be apart before one is moved. */
const APART = 2

/** Tells the server how this player is, does what the person's other devices ask, and keeps in step with a room. */
export function LiveLink() {
  const p = usePlayer()
  const now = useRef(p)
  now.current = p
  const state = (): PlayerState => {
    const { session, playing, position, duration, rate } = now.current
    return { title: session!.title, by: session!.subtitle, workId: session!.work?.id ?? null, holdingId: session!.holdingId, playing, position, duration, rate }
  }
  const what = p.session && (p.session.holdingId ?? p.session.episode?.id)

  // One of the person's own players, for the others to see and to work.
  useEffect(() => {
    if (!what) return
    const stop = new AbortController()
    const obey = (c: Command) => {
      const at = now.current
      at.wake()
      if (c.do === 'play' ? !at.playing : c.do === 'pause' && at.playing) at.toggle()
      else if (c.do === 'seek') at.seek(c.value!)
      else if (c.do === 'back') at.skip(-at.settings.skipBack)
      else if (c.do === 'forward') at.skip(at.settings.skipForward)
      else if (c.do === 'rate') at.setRate(c.value!)
    }
    void keepAsking(stop.signal, async () => {
      const { commands } = await api<{ commands: Command[] }>(`/listening/players/${HERE}/wait`, 'POST', { name: deviceName(navigator.userAgent), state: state() }, stop.signal)
      if (!stop.signal.aborted) commands.forEach(obey)
      return true
    })
    return () => stop.abort()
    // Asked anew when any of these change, so the others hear of it.
  }, [what, p.playing, p.rate, p.acts])
  useEffect(() => {
    if (!what) return
    return () => void api(`/listening/players/${HERE}`, 'DELETE').catch(() => undefined)
  }, [what])

  // Listening together: what the room does, this player does.
  const { room } = p
  const known = useRef<{ state: RoomState; at: number } | null>(null)
  useEffect(() => {
    known.current = null
    if (!room) return
    const stop = new AbortController()
    const follow = () => {
      const k = known.current
      const at = now.current
      if (!k || at.loading) return
      const place = placeNow(k.state, k.at, Date.now())
      if (at.duration && place >= at.duration) return
      at.go({ playing: k.state.playing, rate: k.state.rate, ...(Math.abs(place - at.position) > APART ? { position: place } : {}) })
    }
    void keepAsking(stop.signal, async () => {
      try {
        const got = await api<RoomState>(`/listening/rooms/${room}/wait`, 'POST', { place: HERE, since: known.current?.state.version ?? 0 }, stop.signal)
        if (stop.signal.aborted) return false
        known.current = { state: got, at: Date.now() - got.age }
        now.current.setPeople(got.people, got.by)
        if (now.current.session?.holdingId !== got.holdingId) await now.current.playWork(got.workId, got.holdingId)
        follow()
        return true
      } catch (err) {
        // The room is gone, or this person may not be in it any more.
        if (err instanceof ToolsError && [403, 404].includes(err.status)) return void now.current.setRoom(null, true), false
        throw err
      }
    })
    // A slow connection falls behind; this brings it back without a word to the others.
    const timer = setInterval(follow, 1000)
    return () => {
      stop.abort()
      clearInterval(timer)
      void api(`/listening/rooms/${room}/${HERE}`, 'DELETE').catch(() => undefined)
    }
  }, [room])

  // Another book was chosen here: that is leaving.
  const holding = p.session?.holdingId
  useEffect(() => {
    if (known.current && holding !== known.current.state.holdingId) now.current.setRoom(null)
  }, [holding])

  // What someone does here, everyone's player does. Told once it has settled.
  const told = useRef(p.acts)
  useEffect(() => {
    if (told.current === p.acts) return
    told.current = p.acts
    if (!room) return
    // Until it is told, what the room said before must not undo it.
    known.current = null
    const id = setTimeout(() => {
      void api<RoomState>(`/listening/rooms/${room}`, 'PUT', { state: state() }).then(
        (got) => (known.current = { state: got, at: Date.now() - got.age }),
        () => undefined
      )
    }, 300)
    return () => clearTimeout(id)
  }, [room, p.acts])
  return null
}
