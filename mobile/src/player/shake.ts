import { Accelerometer } from 'expo-sensors'

/** Readings in g: a shake is a few strong jolts within a short time. */
export interface Reading {
  x: number
  y: number
  z: number
  at: number
}

const JOLT_G = 1.8
const JOLTS = 3
const WINDOW_MS = 1200

/** Whether the last readings add up to a shake: enough jolts (beyond gravity) inside the window. */
export function isShake(readings: Reading[], now = Date.now()): boolean {
  let jolts = 0
  for (const r of readings) {
    if (now - r.at > WINDOW_MS) continue
    if (Math.sqrt(r.x * r.x + r.y * r.y + r.z * r.z) >= JOLT_G) jolts++
  }
  return jolts >= JOLTS
}

/** Calls onShake (at most once a couple of seconds) while listening. Returns a stop function. */
export function listenForShake(onShake: () => void): () => void {
  const recent: Reading[] = []
  let quietUntil = 0
  Accelerometer.setUpdateInterval(100)
  const sub = Accelerometer.addListener(({ x, y, z }) => {
    const now = Date.now()
    recent.push({ x, y, z, at: now })
    while (recent.length && now - recent[0].at > WINDOW_MS) recent.shift()
    if (now < quietUntil || !isShake(recent, now)) return
    quietUntil = now + 2000
    recent.length = 0
    onShake()
  })
  return () => sub.remove()
}
