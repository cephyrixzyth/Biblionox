/** What the server keeps of a player for the person's other devices. */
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
export interface OtherPlayer extends PlayerState {
  id: string
  name: string
  /** Milliseconds since it said so. */
  age: number
}
export interface Command {
  do: 'play' | 'pause' | 'seek' | 'back' | 'forward' | 'rate'
  value?: number
}
export interface RoomState {
  code: string
  workId: string
  holdingId: string
  version: number
  playing: boolean
  position: number
  rate: number
  age: number
  by: string
  people: string[]
}

/** randomUUID is only there on https and localhost, and many servers at home have neither. */
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** This open page, as the server knows it. */
export const HERE = newId()

/** Where a player is by now, from where it said it was. */
export const placeNow = (s: Pick<RoomState, 'playing' | 'position' | 'rate'>, askedAt: number, now: number) => s.position + (s.playing ? ((now - askedAt) / 1000) * s.rate : 0)

/** "Firefox on Android", from what the browser says of itself. */
export function deviceName(agent: string): string {
  const pick = (list: [RegExp, string][]) => list.find(([re]) => re.test(agent))?.[1]
  const browser = pick([[/Edg/, 'Edge'], [/OPR|Opera/, 'Opera'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']])
  const system = pick([[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/CrOS/, 'ChromeOS'], [/Mac OS/, 'Mac'], [/Linux/, 'Linux']])
  return [browser, system].filter(Boolean).join(' · ') || 'Biblionox'
}
