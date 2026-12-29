import { randomBytes } from 'node:crypto'

/**
 * What is playing where, kept in memory only: a person's players, so one can work another, and rooms
 * where several people hear one book together. A player asks what is new and is answered when there
 * is something, or after a while with nothing, which works through any proxy.
 */

const bad = (m: string) => Object.assign(new Error(m), { name: 'BadInput' })
const gone = (m: string) => Object.assign(new Error(m), { name: 'NotFound' })

export const WAIT_MS = 25_000
/** A player or person not heard from for this long is gone. */
const GONE_MS = WAIT_MS + 15_000
/** One whose connection was cut is gone sooner; a page that asks anew is back well before this. */
const CUT_MS = 2500
/** A room nobody is in is kept a little, for someone who loads the page again. */
const EMPTY_ROOM_MS = 5 * 60_000

export interface PlayerState {
  title: string
  by: string
  workId: string | null
  holdingId: string | null
  playing: boolean
  position: number
  duration: number
  rate: number
}
export interface Command {
  do: 'play' | 'pause' | 'seek' | 'back' | 'forward' | 'rate'
  value?: number
}

const text = (v: unknown, most: number) => (typeof v === 'string' ? v.trim().slice(0, most) : '')
const num = (v: unknown, lo: number, hi: number, otherwise: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : otherwise)
const DAYS = 60 * 60 * 24 * 30

function cleanState(input: unknown): PlayerState {
  const s = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  return {
    title: text(s.title, 500),
    by: text(s.by, 500),
    workId: text(s.workId, 36) || null,
    holdingId: text(s.holdingId, 36) || null,
    playing: s.playing === true,
    position: num(s.position, 0, DAYS, 0),
    duration: num(s.duration, 0, DAYS, 0),
    rate: num(s.rate, 0.5, 3.5, 1)
  }
}

/** One open question: answered once, by news or by the clock. */
class Waiter {
  private answer: (() => void) | null = null
  wait(ms: number, closed: (stop: () => void) => void): Promise<void> {
    // Only the newest question counts; an older one from the same place is let go.
    this.wake()
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        if (this.answer === done) this.answer = null
        resolve()
      }
      const timer = setTimeout(done, ms)
      timer.unref()
      this.answer = done
      closed(done)
    })
  }
  wake() {
    this.answer?.()
  }
}

interface Player {
  id: string
  name: string
  state: PlayerState
  at: number
  seen: number
  /** When its connection was cut, until it asks again. */
  cut: number | null
  /** Counts its questions, to know the newest. */
  asks: number
  commands: Command[]
  waiter: Waiter
}
interface Room {
  code: string
  workId: string
  holdingId: string
  version: number
  playing: boolean
  position: number
  rate: number
  at: number
  /** The last thing done, and by whom. */
  by: string
  seen: number
  people: Map<string, { name: string; seen: number; cut: number | null; asks: number; waiter: Waiter }>
}

const players = new Map<string, Map<string, Player>>()
const rooms = new Map<string, Room>()

const isGone = (p: { seen: number; cut: number | null }, now: number) => now - p.seen > GONE_MS || (p.cut !== null && now - p.cut > CUT_MS)

function tidy(now = Date.now()) {
  for (const [user, own] of players) {
    for (const [id, p] of own) if (isGone(p, now)) own.delete(id)
    if (!own.size) players.delete(user)
  }
  for (const [code, room] of rooms) {
    for (const [id, p] of room.people) {
      if (!isGone(p, now)) continue
      room.people.delete(id)
      changed(room)
    }
    if (!room.people.size && now - room.seen > EMPTY_ROOM_MS) rooms.delete(code)
  }
}

// ---- One person's players ----

/** A player says how it is, and hears what it is asked to do. */
export async function waitForCommands(userId: string, id: string, input: { name?: unknown; state?: unknown }, closed: (stop: () => void) => void, ms = WAIT_MS): Promise<Command[]> {
  tidy()
  const own = players.get(userId) ?? players.set(userId, new Map()).get(userId)!
  if (!own.has(id) && own.size >= 20) throw bad('Too many players are open')
  const now = Date.now()
  const p: Player = own.get(id) ?? { id, name: '', state: cleanState(null), at: now, seen: now, cut: null, asks: 0, commands: [], waiter: new Waiter() }
  Object.assign(p, { name: text(input.name, 80), state: cleanState(input.state), at: now, seen: now, cut: null })
  own.set(id, p)
  if (!p.commands.length) {
    const asked = ++p.asks
    await p.waiter.wait(ms, (stop) =>
      closed(() => {
        // Unless it has asked again since.
        if (p.asks === asked) p.cut = Date.now()
        stop()
      })
    )
    // Cut off: what it was told in the meantime is for its next question.
    if (p.cut !== null) return []
  }
  p.seen = Date.now()
  return p.commands.splice(0)
}

export function forgetPlayer(userId: string, id: string) {
  const p = players.get(userId)?.get(id)
  players.get(userId)?.delete(id)
  p?.waiter.wake()
}

export function playersOf(userId: string) {
  tidy()
  const now = Date.now()
  return [...(players.get(userId)?.values() ?? [])].map((p) => ({ id: p.id, name: p.name, ...p.state, age: now - p.at }))
}

export function tellPlayer(userId: string, id: string, input: { do?: unknown; value?: unknown }) {
  tidy()
  const p = players.get(userId)?.get(id)
  if (!p) throw gone('That player is closed')
  if (!['play', 'pause', 'seek', 'back', 'forward', 'rate'].includes(input.do as string)) throw bad('Unknown command')
  const command: Command = { do: input.do as Command['do'] }
  if (command.do === 'seek' || command.do === 'rate') {
    if (typeof input.value !== 'number' || !Number.isFinite(input.value)) throw bad('Give a number')
    command.value = command.do === 'seek' ? num(input.value, 0, DAYS, 0) : num(input.value, 0.5, 3.5, 1)
  }
  p.commands = [...p.commands, command].slice(-50)
  p.waiter.wake()
}

// ---- Listening together ----

const changed = (room: Room) => {
  room.version++
  for (const p of room.people.values()) p.waiter.wake()
}
const roomJson = (room: Room) => ({
  code: room.code,
  workId: room.workId,
  holdingId: room.holdingId,
  version: room.version,
  playing: room.playing,
  position: room.position,
  rate: room.rate,
  age: Date.now() - room.at,
  by: room.by,
  people: [...room.people.values()].map((p) => p.name)
})
export type RoomState = ReturnType<typeof roomJson>

export function findRoom(code: string): Room {
  tidy()
  const room = rooms.get(code)
  if (!room) throw gone('Everyone has left, so this has ended')
  return room
}

export function openRoom(name: string, input: { workId: string; holdingId: string; state?: unknown }): RoomState {
  tidy()
  if (rooms.size >= 200) throw bad('Too many are listening together right now')
  const s = cleanState(input.state)
  const room: Room = { code: randomBytes(12).toString('hex'), workId: input.workId, holdingId: input.holdingId, version: 1, playing: s.playing, position: s.position, rate: s.rate, at: Date.now(), by: name, seen: Date.now(), people: new Map() }
  rooms.set(room.code, room)
  return roomJson(room)
}

/** Someone in the room asks for what changed after the version they have. `place` is one open page. */
export async function waitInRoom(room: Room, place: string, name: string, since: number, closed: (stop: () => void) => void, ms = WAIT_MS): Promise<RoomState> {
  const now = Date.now()
  room.seen = now
  const me = room.people.get(place)
  if (me) Object.assign(me, { seen: now, cut: null })
  else {
    if (room.people.size >= 50) throw bad('Too many are listening together right now')
    room.people.set(place, { name, seen: now, cut: null, asks: 0, waiter: new Waiter() })
    changed(room)
  }
  const here = room.people.get(place)!
  const asked = ++here.asks
  if (room.version <= since)
    await here.waiter.wait(ms, (stop) =>
      closed(() => {
        if (here.asks === asked) {
          here.cut = Date.now()
          // The others hear of it even if nothing else happens.
          setTimeout(() => tidy(), CUT_MS + 100).unref()
        }
        stop()
      })
    )
  if (here.cut === null) here.seen = Date.now()
  return roomJson(room)
}

export function actInRoom(room: Room, name: string, input: unknown): RoomState {
  const s = cleanState(input)
  Object.assign(room, { playing: s.playing, position: s.position, rate: s.rate, at: Date.now(), by: name })
  changed(room)
  return roomJson(room)
}

export function leaveRoom(room: Room, place: string) {
  const p = room.people.get(place)
  if (!p) return
  room.people.delete(place)
  room.seen = Date.now()
  p.waiter.wake()
  changed(room)
}
